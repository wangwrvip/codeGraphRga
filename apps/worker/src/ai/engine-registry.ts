import type { AIReviewer, ContextSnippet, ReviewInput } from '@kb/shared';
import { logWarn } from '@kb/shared';
import type { LlmClient } from '@kb/llm-client';
import type { DataSource } from 'typeorm';
import { writeAudit } from '../sync/audit';
import { ClaudeHeadlessReviewer } from './claude-headless.reviewer';
import { LlmRagReviewer } from './llm-rag.reviewer';

/** 连续失败多少次判定引擎不可用（单次抖动不该把引擎换掉） */
const FALLBACK_THRESHOLD = 2;

/** 默认引擎：未知名、以及 claude-headless 降级后的落点 */
const DEFAULT_ENGINE = 'llm-rag';

/** `notifyUsers` 的最小面（只用到这四个参数），生产接 `NotifyProcessor` */
export interface EngineNotifier {
  notifyUsers(
    projectId: number,
    userIds: number[],
    msg: { title: string; markdown: string; level: 'info' | 'alert' },
    link: string | null,
  ): Promise<unknown>;
}

export interface EngineContext {
  /** codegraph MCP 指向的项目索引目录 */
  workdir: string;
  llm: LlmClient | null;
  contextProvider: (input: ReviewInput) => Promise<ContextSnippet[]>;
  contextBudget: number;
  diffBudget: number;
  /** `KB_AI_IMPACT_BUDGET`：影响面段落的预算（与 diffBudget 一样必须透传，见 `cached`） */
  impactBudget: number;
  /** `KB_AI_OUTPUT_BUDGET_TOKENS`：初审 LLM 输出预算（token，适配层 ~4× 放大成 max_tokens 下发） */
  outputBudgetTokens: number;
  /** `KB_AI_REQUEST_TIMEOUT_MS`：初审 LLM 请求超时（ms，仅初审这一处调用） */
  requestTimeoutMs: number;
  /** 告警与审计要挂到哪个项目上（初审是按项目跑的） */
  projectId: number;
  ds: DataSource;
  notify: EngineNotifier;
  proxy?: string;
  binary?: string;
  /** 探测用注入点（与 `ClaudeHeadlessReviewer` 的 run 同一个面），默认由 reviewer 自行 spawn */
  run?: (args: string[], env: NodeJS.ProcessEnv, cwd?: string) => Promise<string>;
}

/**
 * 初审引擎注册表（design §5.2 的「健康检查与自动回退」）。
 *
 * 三条纪律：
 *
 * 1. **降级是「本进程内」的**：计数与 `degraded` 标记都活在实例字段里，不落库、不跨进程。
 *    这是刻意的——本任务的范围是「连续探测失败就别再把初审交给它」，把可用性状态做成
 *    持久化事实需要运维面（谁能手动恢复、多久重置），那是另一个任务。重启 worker 即重新评估。
 * 2. **降级必须被看见**：写一条 `ai/error{reason:'engine-fallback'}` 审计 + 一条
 *    `level='alert'` 的 admin 站内信。**只发一次**——降级后每次探测都还失败，
 *    若每次都告警，收件箱会被同一条消息刷满，反而没人看了。
 * 3. **降级不可逆**：已经降级的进程不再因为「探测又成功一次」切回去。二进制在不在
 *    与「整条 CLI+MCP 链路稳不稳」是两件事，来回切换会让初审行为变成随机。
 *
 * 副作用（审计/通知）自身失败**不得**让 `probe` 抛错：降级已经生效，调用方（T19 的编排）
 * 不该因为记账写不进去而中断整批初审。
 */
export class EngineRegistry {
  private readonly ctx: EngineContext;
  /** 引擎实例缓存：每次 `get` 都重建的话，下面这些进程内状态会被绕开 */
  private readonly cache = new Map<string, AIReviewer>();
  /** claude-headless 的连续失败计数（成功一次即清零） */
  private claudeFailures = 0;
  /** claude-headless 已降级（本进程内，不可逆） */
  private claudeDegraded = false;
  /** 降级告警是否已发（只发一次） */
  private fallbackAlerted = false;

  constructor(ctx: EngineContext) {
    this.ctx = ctx;
  }

  /**
   * 按配置取引擎。未知名 → 回退默认引擎（配置里写了个我们还没实现的引擎名，
   * 不该让这条提交的初审直接停摆）；已降级 → claude-headless 一律换成 llm-rag。
   */
  get(engine: string): AIReviewer {
    return this.cached(this.resolve(engine));
  }

  /** 实际生效的引擎名（`get` 的解析结果，供 T19 落 `review_comments.engine` 与审计） */
  private resolve(engine: string): string {
    // 认得的引擎只有两个；其余（含空串、未来引擎名）一律落到默认引擎。
    // claude-headless 若已降级，同样落到默认引擎——降级就是「不再交给它」。
    if (engine === 'claude-headless') return this.claudeDegraded ? DEFAULT_ENGINE : 'claude-headless';
    return DEFAULT_ENGINE;
  }

  private cached(engine: string): AIReviewer {
    const hit = this.cache.get(engine);
    if (hit !== undefined) return hit;

    const reviewer =
      engine === 'claude-headless'
        ? new ClaudeHeadlessReviewer({
            workdir: this.ctx.workdir,
            // diffBudget 必须透传（T18 审查发现的真实缺口）：本引擎原先用模块常量 4096，
            // 于是部署调大 `KB_AI_DIFF_BUDGET` 时两个引擎对同一份 diff 的截断不同——
            // 「预算可配置」在 claude-headless 这条路上是假的（T19 装配时补上）
            diffBudget: this.ctx.diffBudget,
            // 同一个理由适用于影响面预算：给了一个引擎、漏了另一个，等于「预算可配」是假的
            impactBudget: this.ctx.impactBudget,
            proxy: this.ctx.proxy,
            binary: this.ctx.binary,
            run: this.ctx.run,
          })
        : new LlmRagReviewer({
            llm: this.ctx.llm,
            contextBudget: this.ctx.contextBudget,
            diffBudget: this.ctx.diffBudget,
            impactBudget: this.ctx.impactBudget,
            // 输出预算与超时只在 llm-rag 这条路上生效（claude-headless 不走 LLM 适配层）
            outputBudgetTokens: this.ctx.outputBudgetTokens,
            requestTimeoutMs: this.ctx.requestTimeoutMs,
            contextProvider: this.ctx.contextProvider,
          });
    this.cache.set(engine, reviewer);
    return reviewer;
  }

  /**
   * 健康探测 + 连续失败计数。
   *
   * 返回 `{ ok, fallback }`：`fallback` 表示**本次探测触发了降级**（而非「当前处于降级态」）。
   * 计数达到阈值时归零再降级，否则降级之后再失败一次就又「触发」一次，告警会随之翻倍。
   */
  async probe(engine: string): Promise<{ ok: boolean; fallback: boolean }> {
    if (engine !== 'claude-headless') {
      // 默认引擎没有可退的地方（它就是兜底），因此不参与降级计数，只如实回报健康
      return { ok: await this.healthOf(DEFAULT_ENGINE), fallback: false };
    }

    const ok = await this.healthOf('claude-headless');
    if (ok) {
      // 成功一次即清零：连续失败必须是**连续**的
      this.claudeFailures = 0;
      return { ok: true, fallback: false };
    }

    this.claudeFailures += 1;
    if (this.claudeFailures < FALLBACK_THRESHOLD) {
      logWarn('ai', `项目 ${this.ctx.projectId} claude-headless 探测失败（连续 ${this.claudeFailures}/${FALLBACK_THRESHOLD}，达标即降级）`);
      return { ok: false, fallback: false };
    }

    // 触发降级：计数先归零，再落降级副作用
    this.claudeFailures = 0;
    this.claudeDegraded = true;
    logWarn('ai', `项目 ${this.ctx.projectId} claude-headless 连续 ${FALLBACK_THRESHOLD} 次探测失败，降级切换为 ${DEFAULT_ENGINE}（本进程内不可逆，重启重新评估）`);
    await this.reportFallback();
    return { ok: false, fallback: true };
  }

  /** 单个引擎的健康探测；探测面自身不抛错（详见各实现），这里仍兜一层防止装配错漏 */
  private async healthOf(engine: string): Promise<boolean> {
    try {
      return await this.cached(engine).health();
    } catch {
      return false;
    }
  }

  /**
   * 降级的可观测面。**只发一次**：`fallbackAlerted` 一旦置位，后续（哪怕降级再次被触发——
   * 例如运维手工清了标记）也不再刷 admin 收件箱。
   *
   * 审计与通知各自独立兜错：两者是**互相独立的到达路径**（审计给排查、站内信给人），
   * 一条失败不该把另一条也带走。
   */
  private async reportFallback(): Promise<void> {
    if (this.fallbackAlerted) return;
    this.fallbackAlerted = true;

    try {
      await writeAudit(this.ctx.ds, this.ctx.projectId, 'ai', 'error', {
        reason: 'engine-fallback',
        engine: 'claude-headless',
      });
    } catch (e) {
      logWarn('ai', `项目 ${this.ctx.projectId} 引擎降级审计未写入：${errorText(e)}`);
    }

    try {
      await this.ctx.notify.notifyUsers(
        this.ctx.projectId,
        await this.adminIds(),
        {
          title: `AI 初审引擎降级：claude-headless → ${DEFAULT_ENGINE}`,
          markdown:
            `claude-headless 连续 ${FALLBACK_THRESHOLD} 次健康探测失败，已在本进程内切换为 ${DEFAULT_ENGINE}，` +
            '初审不会中断。请检查 claude CLI 与 codegraph MCP 是否可用。',
          // alert：引擎故障不受静默时段限制（design §3.5），否则告警会在夜里被默默吃掉
          level: 'alert',
        },
        null,
      );
    } catch (e) {
      logWarn('ai', `项目 ${this.ctx.projectId} 引擎降级告警未送出：${errorText(e)}`);
    }
  }

  /** admin 收件人；查不到时返回空数组（`notifyUsers` 对空数组是安全的空操作） */
  private async adminIds(): Promise<number[]> {
    return adminUserIds(this.ctx.ds, this.ctx.projectId);
  }
}

/**
 * admin 收件人名单（「引擎故障要告诉谁」只有一份实现）。
 *
 * 查不到人**不抛错**、返回空数组：`notifyUsers` 对空数组是安全的空操作，而告警面把调用方
 * 带崩是最没道理的失败模式。T19 的初审降级告警与 T18 的降级告警共用本函数。
 */
export async function adminUserIds(ds: DataSource, projectId: number): Promise<number[]> {
  try {
    const rows = (await ds.query(`SELECT id FROM users WHERE role='admin' ORDER BY id`)) as Array<{ id: number }>;
    return rows.map((r) => r.id);
  } catch (e) {
    logWarn('ai', `项目 ${projectId} 取 admin 名单失败，告警将没有收件人：${errorText(e)}`);
    return [];
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
