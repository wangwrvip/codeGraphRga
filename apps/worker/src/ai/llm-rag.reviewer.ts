import {
  AI_IMPACT_DEFAULT_BUDGET,
  AI_OUTPUT_DEFAULT_BUDGET_TOKENS,
  AI_REQUEST_DEFAULT_TIMEOUT_MS,
  changedRanges,
  logInfo,
  logWarn,
  type AIReviewer,
  type ContextSnippet,
  type Finding,
  type ReviewInput,
} from '@kb/shared';
import { newSessionId, type LlmClient } from '@kb/llm-client';
import { flattenDiff, formatImpact, pickContext } from './budget';
import { parseFindings } from './parse-findings';

const SYSTEM_PROMPT =
  '你是资深代码评审员。仅基于给定上下文逐条给出结构化 Finding，找不到问题就返回空数组 `[]`。只输出 JSON 数组，不要解释。';

/**
 * `llm-rag` 初审引擎（默认引擎，design §5.2）：单轮 RAG——把 diff、影响面、检索回的源码
 * 拼成一段封闭上下文，让内网 OpenAI 兼容端点产出一份结构化意见。
 *
 * 三条设计要点：
 *
 * 1. **上下文必须封闭**：prompt 里只有我们给的东西，不给模型任何检索工具。防幻觉靠
 *    「上下文封闭 + prompt 约束 + 行号后校验」三件套，缺一条就会有锚到别处去的意见。
 * 2. **「没问题」与「没看成」必须分开**：`[]` 是合法答案（照原样返回，**不重试**——
 *    重试只会把一句「没问题」反复问成编造意见）；解析失败才重试一次，仍失败则抛错，
 *    由 T19 落到 `ai_state='unavailable'`。
 * 3. **不自己拼 sessionId 就没人拼**：T11 的口径是「省略即每次新 UUID」，所以重试
 *    必须显式带上首次的 id，否则第二次会是一次**全新会话**（上游路由/缓存都会分叉）。
 */
export class LlmRagReviewer implements AIReviewer {
  readonly engine = 'llm-rag';

  constructor(
    private readonly deps: {
      llm: LlmClient | null;
      contextBudget: number;
      diffBudget: number;
      /** 影响面段落的预算（`KB_AI_IMPACT_BUDGET`），缺省回退默认预算（既有单测的构造形态不变） */
      impactBudget?: number;
      /** 输出预算（`KB_AI_OUTPUT_BUDGET_TOKENS`，token）：适配层按 ~4× 放大成 max_tokens 下发。
       *  缺省回退默认（既有单测的构造形态不变）。实测 3200 会被 reasoning 长尾撞满致
       *  content 空 → unavailable。 */
      outputBudgetTokens?: number;
      /** 请求超时（`KB_AI_REQUEST_TIMEOUT_MS`，ms）：预算加宽后生成时长随之变长，适配层默认
       *  120s 会被长尾撞满（实测 2026-09-28 重跑初审两轮全超时）。缺省回退默认；仅初审
       *  这一处调用生效，notify 摘要 / QA 不受影响。 */
      requestTimeoutMs?: number;
      contextProvider: (input: ReviewInput) => Promise<ContextSnippet[]>;
    },
  ) {}

  async review(input: ReviewInput): Promise<Finding[]> {
    const llm = this.deps.llm;
    if (llm === null) throw new Error('未配置 LLM 端点');

    const user = await this.buildUserPrompt(input);
    const sessionId = newSessionId();
    const outputBudgetTokens = this.deps.outputBudgetTokens ?? AI_OUTPUT_DEFAULT_BUDGET_TOKENS;
    const requestTimeoutMs = this.deps.requestTimeoutMs ?? AI_REQUEST_DEFAULT_TIMEOUT_MS;

    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await llm.chat({ system: SYSTEM_PROMPT, user, maxTokens: outputBudgetTokens, timeoutMs: requestTimeoutMs, sessionId });
        const { findings, emptyArrayAnswer } = parseFindings(raw);
        // 空数组分两种：`emptyArrayAnswer` 才是「看过了，没问题」；其余空结果（全项非法）
        // 算失败、值得重试。判据由**解析层**给出，不在上层重扫 raw 文本——裸正则会漏判
        // **能通过解析的**坏输出（实测反例 `'[{"findings":[]}]'`：正则命中、解析层判 false，
        // 见 `parseFindings` 的 docstring，修复轮 I-2）。
        if (findings.length === 0 && !emptyArrayAnswer) throw new Error('LLM 未产出任何合法 Finding');
        const anchored = this.anchor(input.diff, findings);
        // 行号没锚住的（模型给了「看起来像」的行号）：退化为整体意见。数量多意味着模型在
        // 对着旧版本行号猜，值得在日志里直接看见，而不是到评审页上逐条点开才发现全是无锚点意见
        const dropped = findings.filter((f, i) => f.line !== null && anchored[i].line === null).length;
        if (dropped > 0) {
          logInfo('ai', `项目 ${input.projectId} llm-rag 解析：${findings.length} 条意见中 ${dropped} 条行号未命中变更区间，退化为整体意见`);
        }
        return anchored;
      } catch (e) {
        lastError = e;
        // 只在首次失败时记重试日志：第二次失败的上下文由抛出的错误（含「已重试 1 次」）带给
        // 编排层落终态日志，这里再记一条就是同一故障打两遍
        if (attempt === 0) {
          logWarn('ai', `项目 ${input.projectId} llm-rag 首次调用失败，同会话重试一次：${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
    // 两次都没成：抛错而不是返回 []——T19 靠这个区分 done 与 unavailable
    throw new Error(`AI 初审失败（已重试 1 次）：${String((lastError as Error)?.message ?? lastError).slice(0, 200)}`);
  }

  async health(): Promise<boolean> {
    return (await this.deps.llm?.health()) ?? false;
  }

  /** 组装 user prompt：diff（预算内截断）+ 影响面摘要 + 检索回的源码片段（预算内裁剪）+ 输出模板 */
  private async buildUserPrompt(input: ReviewInput): Promise<string> {
    // 上下文取不到不该阻塞初审（设计意图），但**不能静默**：`contextProvider` 抛
    // `UnparsableCodegraphOutputError` 意味着 `codegraph node` 的输出格式可能已漂移，
    // 若不记信号就会退化成「初审永远没有源码可看」而无人知晓。
    // 记一条 warn 后仍然按「可空上下文」继续——「不阻塞」与「可观测」两者同时成立。
    let snippets: ContextSnippet[] = [];
    try {
      snippets = await this.deps.contextProvider(input);
    } catch (e) {
      logWarn(
        'ai',
        `项目 ${input.projectId} 取源码上下文失败，本次初审按无上下文继续：${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      snippets = [];
    }
    const { picked } = pickContext(this.prioritize(input, snippets), this.deps.contextBudget);

    const sections = [
      '上下文：',
      '',
      '## 变更 diff',
      flattenDiff(input.diff, this.deps.diffBudget) || '（无 diff）',
      '',
      '## 影响面（变更符号 → 调用方）',
      formatImpact(input.impact, this.deps.impactBudget ?? AI_IMPACT_DEFAULT_BUDGET) || '（无影响面信息）',
      '',
      '## 相关源码',
      picked.length > 0
        ? picked.map((s) => `### ${s.path}:${s.line}\n${s.text}`).join('\n\n')
        : '（未取到相关源码）',
      '',
      '请输出 Finding 数组，每项字段 `path`/`line`/`severity`(info|warn|error)/`message`/`evidence`(可选)。',
    ];
    return sections.join('\n');
  }

  /**
   * 按「变更符号 → 调用方 → 其余相关」给片段排序（`pickContext` 只按给定顺序保序裁剪，
   * 排序是调用方的职责——只有这里知道谁是变更符号）。
   *
   * 稳定排序：同优先级内部保持 `contextProvider` 给的顺序（那是索引的行序，比任意重排更有意义）。
   */
  private prioritize(input: ReviewInput, snippets: ContextSnippet[]): ContextSnippet[] {
    const changed = new Set<string>();
    const callers = new Set<string>();
    for (const f of input.impact.files) {
      for (const s of f.symbols) changed.add(anchorKey(s.path, s.line));
      for (const c of f.callers) callers.add(anchorKey(c.path, c.line));
    }

    const rank = (s: ContextSnippet): number => {
      const k = anchorKey(s.path, s.line);
      if (changed.has(k)) return 0;
      if (callers.has(k)) return 1;
      return 2;
    };
    return [...snippets].sort((a, b) => rank(a) - rank(b));
  }

  /**
   * 行号锚定校验：`line` 必须落在该文件 diff 的**变更行区间**内，否则置 `null`。
   *
   * 这是防幻觉的最后一道：模型经常给一个「看起来像」的行号（比如 change 之前的旧行号、
   * 或同文件里相邻的函数），而评审页会把 `line` 直接当锚点渲染。宁可退化成整体性意见
   * （`line=null`，仍显示在评审页上），也不能锚到错误的代码位置——那比没有锚点更有害。
   *
   * `path` 不在本次变更文件里时同样置 null（区间无从谈起）。
   * 区间口径复用 `changedRanges`（跳过 `newLines===0` 的纯删除 hunk），与影响面计算同源。
   */
  private anchor(diff: ReviewInput['diff'], findings: Finding[]): Finding[] {
    const ranges = new Map<string, Array<{ from: number; to: number }>>();
    for (const f of diff) ranges.set(f.path, changedRanges(f));

    return findings.map((f) => {
      if (f.line === null) return f;
      const rs = ranges.get(f.path);
      if (rs === undefined) return { ...f, line: null };
      const hit = rs.some((r) => f.line! >= r.from && f.line! <= r.to);
      return hit ? f : { ...f, line: null };
    });
  }
}

/** 锚点键：路径与行号（与 `pickContext` 的片段定位同口径） */
const anchorKey = (path: string, line: number): string => `${path}:${line}`;
