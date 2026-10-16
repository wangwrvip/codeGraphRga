import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { LessThan } from 'typeorm';
import type { DataSource } from 'typeorm';
import type { SearchHit, SymbolRef } from '@kb/codegraph-client';
import type { ContextSnippet, PlatformConfig, QaCitation, QaDegradedHit, QaSseEvent } from '@kb/shared';
import {
  QA_CALLERS_LIMIT,
  QA_CALLER_SYMBOLS,
  QA_EXTRACT_MAX_TOKENS,
  QA_HISTORY_MAX_TURNS,
  QA_MAX_SOURCE_SYMBOLS,
  QA_README_MAX_CHARS,
  logInfo,
  logWarn,
} from '@kb/shared';
import type { CliRunner, FtsRow, Retrieval } from '@kb/kb-core';
import { assertIndexReady, codegraphNode, getProjectRowCore, queryMaxRevision, workdirOf, writeAudit } from '@kb/kb-core';
import { newSessionId, type LlmClient } from '@kb/llm-client';
import { QaCacheEntity } from '@kb/db';
import { CitationGuard, type GuardSentence } from './citation-guard';
import { assembleQaContext, mergeSymbolHits, type QaHistoryTurn, type RetrievedSymbol } from './assemble-context';
import { heuristicTerms, parseTermsJson, termDictSection } from './extract-terms';
import { historyFingerprint, isRepeatOfLast, normalizeQuestion, qaCacheKey, shouldReplayRepeat, NOT_FOUND_TEXT } from './cache-key';
import { QaSessionService } from './qa-session.service';

/**
 * §5 QA 编排（检索先行，防幻觉三闸：上下文封闭 + prompt 约束 + 引用锚点校验）。
 * 本类是薄壳：纯函数（提词/组装/缓存键/引用校验）与持久面（会话服务）都在别的文件，
 * 这里只负责 12 步顺序、降级三级裁决与 SSE 事件写出顺序。
 */

/** 编排依赖面：llm/cg/ds 均可注入——int 注 fake LLM 与 fake retrieval，生产由 QaModule 装配 */
export interface QaAnswerDeps {
  ds: DataSource;
  retrieval: Retrieval;
  cfg: PlatformConfig;
  /** 三元组（baseUrl/apiKey/model）不齐 → null（判门走 cfg 对象，不裸读 env） */
  llm: LlmClient | null;
  run: CliRunner;
}

/** DI 令牌：QaModule 以工厂提供（int 测试 overrideProvider 整体替换） */
export const QA_ANSWER_DEPS = Symbol('QA_ANSWER_DEPS');

/** 每个检索词的符号/全文各查多少条（§5.2 明文 limit） */
const RETRIEVAL_LIMIT = 20;

/** 提词的固定 system（§5.1）：只要 JSON 数组，别的都不许说。术语词典段（若有）在调用点追加（见 extractTerms） */
const EXTRACT_SYSTEM = '从问题中提取用于代码检索的英文标识符/关键词，输出 JSON 字符串数组（如 ["symbolA","symbolB"]），不要输出任何其他内容。';

/** 答案的 prompt 契约（§5.3）：纯文本作答 + 显式符号标记 + 上下文封闭（标记语法只出现在字符串里，不进注释） */
const ANSWER_SYSTEM = [
  '你是代码知识库问答助手，只依据用户消息给出的上下文回答，用纯文本作答。',
  '提及上下文里出现的代码符号时，用双方括号标记符号名（例如 [[符号名]] 的写法）。',
  '未出现在上下文里的符号一律不得提及；上下文没有的内容，回答「未在知识库中找到」。',
].join('\n');

/** 第二级降级的固定文案（§5.6：纯检索结果列表 + 文案） */
const DEGRADED_TEXT = 'AI 回答暂不可用，以下为检索到的相关符号（纯检索降级）。';

/** 错误消息摘录（审计 detail 里只放有限长度，防整页响应体刷屏） */
const errMsg = (e: unknown): string => String((e as Error)?.message ?? e).slice(0, 200);

/** 句边界字符集（§5.3 原文集合，与 CitationGuard 一致）：回放按同一套边界切句 */
const SENTENCE_BOUNDARY = /[。！？!?.；;\n]/;

/** 把已落库的答案文本按句切开（缓存命中/重复短路的「按句 delta 回放」用） */
function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (SENTENCE_BOUNDARY.test(text[i])) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out.filter((s) => s.length > 0);
}

/** 工作副本根 README*：只读操作（products/ 只读铁律）；>QA_README_MAX_CHARS 截断；读失败 null */
function readReadme(workdir: string): string | null {
  try {
    const entry = readdirSync(workdir).filter((f) => /^readme/i.test(f)).sort()[0];
    if (!entry) return null;
    const text = readFileSync(join(workdir, entry), 'utf8');
    return text.length > QA_README_MAX_CHARS ? text.slice(0, QA_README_MAX_CHARS) : text;
  } catch {
    return null;
  }
}

const toDegradedHit = (s: RetrievedSymbol): QaDegradedHit => ({ name: s.name, kind: s.kind, path: s.path, line: s.line, url: s.url });

/** 一次流式尝试的产物（重试间互不复用——每次尝试整段重来） */
interface StreamOutcome {
  text: string;
  citations: QaCitation[];
  stripped: number;
}

@Injectable()
export class QaService {
  /** 降级告警去重（进程内）：每 (project, hour) 至多一条 llm-unavailable 审计（§5.6 纪律） */
  private readonly degradedAuditHours = new Set<string>();
  /** 过期缓存清理节流（进程内）：每 10 分钟至多跑一次，DELETE 不判返回值 */
  private lastCacheCleanupAt = 0;

  constructor(
    private readonly sessionSvc: QaSessionService,
    @Inject(QA_ANSWER_DEPS) private readonly deps: QaAnswerDeps,
  ) {}

  /**
   * §5 全流水线；write 回调逐事件写出（控制器传 res.write(sseEncode(e))）。
   * 业务外的异常不再 catch——向上抛给控制器的 error 事件兜底；此时占位 assistant 行
   * 会被清理，不残留空消息。
   */
  async answer(projectId: number, sessionId: number, question: string, write: (e: QaSseEvent) => void): Promise<void> {
    const startedAt = Date.now();
    const { ds, retrieval, cfg, llm, run } = this.deps;
    let finalized = false;

    // —— 步骤 1 前置读取：上一条 user 消息与先前历史必须在 appendUser 之前取
    //（否则本问自己就成了「上一条消息」，重复短路永远为真、历史指纹永远含本问）
    const priorTurns = await this.sessionSvc.historyTurns(sessionId);
    const lastUser = await this.sessionSvc.lastUserContent(sessionId);
    // 重复短路的回放源同样必须在此处取：beginAssistant 的占位行之后就是「最后一条 assistant」了
    const lastAssistant = await this.sessionSvc.lastAssistantAnswer(sessionId);
    const row = await getProjectRowCore(ds, projectId); // 不存在 → 中性 404 上抛
    assertIndexReady(row); // 未就绪 → IndexNotReadyError 上抛（控制器兜底 error 事件）
    // project-disable：停用只标注不拦截。位置在 assertIndexReady 之后、**任何 return 分支之前** ⇒
    // 覆盖全部五条出口（重复短路回放 / 缓存回放 / 检索零命中「未找到」/ 降级 / 正常）。
    // 事件顺序：notice 允许先于 meta 到达——消费端 applyNotice 只 append 到 notices 列表，与 meta 无依赖
    // （qa-view-model.spec.ts 钉住这一点）。不往 prompt 追加停用声明：prompt 承载「不臆测」语义，
    // 加停用声明会诱导模型自我设限；标注归 UI 层（design D5）。
    if (row.disabled_at) {
      write({ event: 'notice', data: { kind: 'project-disabled', disabledAt: new Date(row.disabled_at).toISOString() } });
    }
    const workdir = workdirOf(row);

    const user = await this.sessionSvc.appendUser(sessionId, question);
    await this.sessionSvc.titleFromFirstQuestion(sessionId, question);
    const assistant = await this.sessionSvc.beginAssistant(sessionId);

    try {
      // 历史纳入 ≤QA_HISTORY_MAX_TURNS（§5.7：从最旧截断，保最新；轮内截断由组装的预算语义兜底）
      const history: QaHistoryTurn[] = priorTurns.slice(-QA_HISTORY_MAX_TURNS);
      const metaBase = {
        sessionId,
        userMessageId: user.id,
        assistantMessageId: assistant.id,
      } as const;

      // —— 步骤 2：重复短路（§5.5）——与上一条 user 消息逐字相同 → 零 LLM 回放上一轮答案。
      // 失败答案（降级 /「未找到」）不回放、放行重跑（shouldReplayRepeat 内判定）：
      // 用户逐字重问的意图是重试，回放会把「上一轮没答上」钉死成「永远答不上」
      const repeat = isRepeatOfLast(question, lastUser);
      if (repeat && lastAssistant && shouldReplayRepeat(repeat, lastAssistant)) {
        logInfo('qa', `项目 ${projectId} 重复问句命中会话短路，回放上一轮答案`);
        this.writeReplay(write, { ...metaBase, cached: true, maxRev: null }, lastAssistant.content, lastAssistant.citations, startedAt);
        await this.sessionSvc.finalizeAssistant(assistant.id, lastAssistant.content, lastAssistant.citations, { cached: true, degraded: false });
        finalized = true;
        return;
      }
      // 非重复 / 有问无答 / 失败答案放行重跑：掉出短路，照常走流水线

      // —— 步骤 3：缓存键（§5.5）——maxRev 取 commits 表（零 svn 调用）；指纹 = 被纳入 prompt 的先前轮次
      const maxRev = await queryMaxRevision(ds, projectId);
      const fingerprint = historyFingerprint(history);
      const key = qaCacheKey(normalizeQuestion(question), projectId, maxRev, fingerprint);
      const cachedRow = await ds.getRepository(QaCacheEntity).findOne({ where: { key } });
      if (cachedRow) {
        logInfo('qa', `项目 ${projectId} 命中答案缓存（maxRev=r${maxRev}），回放缓存答案`);
        this.writeReplay(write, { ...metaBase, cached: true, maxRev }, cachedRow.answer, cachedRow.citations, startedAt);
        await this.sessionSvc.finalizeAssistant(assistant.id, cachedRow.answer, cachedRow.citations, { cached: true, degraded: false });
        finalized = true;
        return;
      }

      write({ event: 'meta', data: { ...metaBase, cached: false, maxRev } });

      // —— 步骤 4：提词（§5.1）——不重试；未配置/失败/非法 JSON → 启发式兜底 + extract 审计
      const terms = await this.extractTerms(projectId, question);

      // —— 步骤 5：检索（§5.2）——terms 各一查符号与全文，合并去重 top 8
      const dbPath = join(workdir, '.codegraph', 'codegraph.db');
      const symbolHits: SearchHit[] = [];
      const ftsHits: FtsRow[] = [];
      for (const term of terms) {
        symbolHits.push(...(await retrieval.symbolSearch(projectId, workdir, term, RETRIEVAL_LIMIT)));
        ftsHits.push(...retrieval.fullTextSearch(projectId, dbPath, term, RETRIEVAL_LIMIT));
      }
      const hits = mergeSymbolHits(symbolHits, ftsHits, row.product_slug, row.slug);

      // —— 第三级「未找到」（§5.4/§5.6）：正常终态——固定文案 + done，不调 LLM、不走 error、不写缓存
      if (hits.length === 0) {
        logInfo('qa', `项目 ${projectId} 检索零命中，走第三级「未找到」终态（不调 LLM、不写缓存）`);
        write({ event: 'delta', data: { text: NOT_FOUND_TEXT } });
        await this.sessionSvc.finalizeAssistant(assistant.id, NOT_FOUND_TEXT, null, { cached: false, degraded: false });
        finalized = true;
        write({ event: 'done', data: { citations: [], cached: false, stripped: 0, elapsedMs: Date.now() - startedAt } });
        return;
      }

      // —— 步骤 6：源码片段（top ≤QA_MAX_SOURCE_SYMBOLS；每个符号一次 CLI 进程；单个失败吞掉记审计继续）
      const sources: ContextSnippet[] = [];
      for (const symbol of hits.slice(0, QA_MAX_SOURCE_SYMBOLS)) {
        try {
          sources.push(...(await codegraphNode(run, workdir, symbol.name)));
        } catch (e) {
          await writeAudit(ds, projectId, 'qa', 'info', { step: 'source', symbol: symbol.name, reason: errMsg(e) });
        }
      }

      // —— 步骤 7：调用关系（top ≤QA_CALLER_SYMBOLS，≤QA_CALLERS_LIMIT 条/符号）
      const callers: Array<{ symbol: string; refs: SymbolRef[] }> = [];
      for (const symbol of hits.slice(0, QA_CALLER_SYMBOLS)) {
        callers.push({ symbol: symbol.name, refs: await retrieval.callers(projectId, workdir, symbol.name, QA_CALLERS_LIMIT) });
      }

      // —— 步骤 8：README（工作副本根，只读）
      const readme = readReadme(workdir);

      // —— 步骤 9：组装（§5.2 优先级：源码 > 调用关系 > README；截断 → notice + prompt 声明）
      const assembled = assembleQaContext({ symbols: hits, sources, callers, readme, history }, cfg.qa.contextBudget);
      if (assembled.truncated) write({ event: 'notice', data: { kind: 'truncated-context' } });
      const userPrompt = assembled.truncated
        ? `${assembled.contextPrompt}\n\n（注意：以上上下文可能不完整，被截断的部分请勿臆测。）\n\n## 当前问题\n${question}`
        : `${assembled.contextPrompt}\n\n## 当前问题\n${question}`;

      // —— 步骤 10/11：答案流 + 一级重试 + 二级降级（LLM 未配置直接二级）
      if (!llm) {
        await this.degrade(write, assistant.id, projectId, hits, startedAt);
        finalized = true;
        return;
      }

      // 引用校验的锚点集（§5.3）：命中符号名集合含 callers 名；定位映射只来自命中集
      const known = new Set<string>([...hits.map((h) => h.name), ...callers.flatMap((c) => c.refs.map((r) => r.name))]);
      const resolveMap = new Map(hits.map((h) => [h.name, { symbol: h.name, url: h.url, line: h.line }]));
      const attempt = async (streamSessionId: string): Promise<StreamOutcome> => {
        const outcome: StreamOutcome = { text: '', citations: [], stripped: 0 };
        // 每次尝试一个新守卫：重试整段重来，终态只含该次尝试的产物
        const guard = new CitationGuard(known, (s) => resolveMap.get(s) ?? null);
        const take = (sentence: GuardSentence): void => {
          if (sentence.stripped) {
            outcome.stripped += 1;
            write({ event: 'notice', data: { kind: 'stripped-sentence', symbol: sentence.strippedSymbols[0] } });
            return;
          }
          if (sentence.text.length > 0) {
            outcome.text += sentence.text;
            write({ event: 'delta', data: { text: sentence.text } });
          }
          for (const citation of sentence.citations) {
            outcome.citations.push(citation);
            write({ event: 'citation', data: citation });
          }
        };
        for await (const delta of llm.chatStream({ system: ANSWER_SYSTEM, user: userPrompt, sessionId: streamSessionId })) {
          for (const sentence of guard.push(delta)) take(sentence);
        }
        for (const sentence of guard.flush()) take(sentence);
        return outcome;
      };

      let outcome: StreamOutcome;
      try {
        outcome = await attempt(newSessionId());
      } catch (e) {
        // 一级重试（§5.6）：超时/网络错重试一次，两次间重置会话 sessionId（新 sessionId 整段重来）
        logWarn('qa', `项目 ${projectId} 答案流失败，重置会话重试一次：${e instanceof Error ? e.message : String(e)}`);
        try {
          outcome = await attempt(newSessionId());
        } catch {
          logWarn('qa', `项目 ${projectId} 答案流重试仍失败，进入二级降级（纯检索应答）`);
          await this.degrade(write, assistant.id, projectId, hits, startedAt);
          finalized = true;
          return;
        }
      }

      // —— 步骤 12：done + 落库 + 缓存（degraded=false 才写；repository upsert，禁 raw 写）
      write({
        event: 'done',
        data: { citations: outcome.citations, cached: false, stripped: outcome.stripped, elapsedMs: Date.now() - startedAt },
      });
      const citationsToStore = outcome.citations.length > 0 ? outcome.citations : null;
      await this.sessionSvc.finalizeAssistant(assistant.id, outcome.text, citationsToStore, { cached: false, degraded: false });
      finalized = true;
      await ds.getRepository(QaCacheEntity).upsert(
        [
          {
            key,
            projectId,
            question: normalizeQuestion(question),
            historyFingerprint: fingerprint,
            answer: outcome.text,
            citations: citationsToStore,
            maxRev,
          },
        ],
        ['key'],
      );
      this.cleanupExpiredCacheMaybe();
    } catch (e) {
      // 编排抛错：占位行 best-effort 清理（已终态落库的行不动），异常原样上抛给控制器兜底
      if (!finalized) await this.sessionSvc.discardAssistant(assistant.id);
      throw e;
    }
  }

  /** 回放（重复短路/缓存命中共用）：meta{cached:true} + 按句 delta + citation 重发 + done{cached:true}（§5.5） */
  private writeReplay(
    write: (e: QaSseEvent) => void,
    meta: { sessionId: number; userMessageId: number; assistantMessageId: number; cached: boolean; maxRev: number | null },
    answerText: string,
    citations: QaCitation[] | null,
    startedAt: number,
  ): void {
    write({ event: 'meta', data: meta });
    for (const sentence of splitSentences(answerText)) write({ event: 'delta', data: { text: sentence } });
    for (const citation of citations ?? []) write({ event: 'citation', data: citation });
    write({ event: 'done', data: { citations: citations ?? [], cached: true, stripped: 0, elapsedMs: Date.now() - startedAt } });
  }

  /** 步骤 4：提词——不重试（重试预算留给答案主调用）；任何不可用都启发式兜底 + extract 审计（§5.1） */
  private async extractTerms(projectId: number, question: string): Promise<string[]> {
    const { ds, llm, cfg } = this.deps;
    if (!llm) {
      await writeAudit(ds, projectId, 'qa', 'info', { step: 'extract', fallback: true, reason: 'LLM 未配置' });
      return heuristicTerms(question);
    }
    // 术语词典（KB_QA_TERM_DICT）作为 system 追加段注入：只动 system 不动问题原文
    //（问题进历史指纹与缓存键，必须保持用户手写形态）；空词典 → 原样 system
    const section = termDictSection(cfg.qa.termDict);
    const system = section === '' ? EXTRACT_SYSTEM : `${EXTRACT_SYSTEM}\n${section}`;
    let raw: string;
    try {
      raw = await llm.chat({ system, user: question, maxTokens: QA_EXTRACT_MAX_TOKENS });
    } catch (e) {
      await writeAudit(ds, projectId, 'qa', 'info', { step: 'extract', fallback: true, reason: errMsg(e) });
      return heuristicTerms(question);
    }
    const terms = parseTermsJson(raw);
    if (terms === null) {
      await writeAudit(ds, projectId, 'qa', 'info', { step: 'extract', fallback: true, reason: '输出非法 JSON' });
      return heuristicTerms(question);
    }
    return terms;
  }

  /** 第二级降级（§5.6）：告警按 (project, hour) 去重 + degraded{hits} + 固定文案 + degraded=true 落库 + done */
  private async degrade(
    write: (e: QaSseEvent) => void,
    assistantMessageId: number,
    projectId: number,
    hits: RetrievedSymbol[],
    startedAt: number,
  ): Promise<void> {
    const { ds } = this.deps;
    logWarn('qa', `项目 ${projectId} 答案流两连败，降级纯检索应答（${hits.length} 条命中）`);
    const hourBucket = Math.floor(Date.now() / 3_600_000);
    const dedupKey = `${projectId}:${hourBucket}`;
    if (!this.degradedAuditHours.has(dedupKey)) {
      this.degradedAuditHours.add(dedupKey);
      await writeAudit(ds, projectId, 'qa', 'info', { reason: 'llm-unavailable' });
    }
    write({ event: 'degraded', data: { mode: 'retrieval-only', hits: hits.map(toDegradedHit) } });
    write({ event: 'delta', data: { text: DEGRADED_TEXT } });
    await this.sessionSvc.finalizeAssistant(assistantMessageId, DEGRADED_TEXT, null, { cached: false, degraded: true });
    write({ event: 'done', data: { citations: [], cached: false, stripped: 0, elapsedMs: Date.now() - startedAt } });
  }

  /** 过期缓存清理：进程内每 10 分钟至多一次；DELETE 不判返回值（平台陷阱：raw 计数不可判） */
  private cleanupExpiredCacheMaybe(): void {
    const now = Date.now();
    if (now - this.lastCacheCleanupAt < 10 * 60_000) return;
    this.lastCacheCleanupAt = now;
    const cutoff = new Date(now - this.deps.cfg.qa.cacheTtlDays * 86_400_000);
    void this.deps.ds
      .getRepository(QaCacheEntity)
      .delete({ createdAt: LessThan(cutoff) })
      .catch(() => undefined);
  }
}
