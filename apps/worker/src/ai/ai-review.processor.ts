import type { DataSource } from 'typeorm';
import { ReviewCommentEntity } from '@kb/db';
import {
  loadPlatformConfig,
  logInfo,
  logWarn,
  projectWorkdir,
  type AiBatchSummary,
  type AiState,
  type AIReviewer,
  type CommitImpact,
  type ContextSnippet,
  type DiffFile,
  type Finding,
  type PlatformConfig,
  type ReviewInput,
} from '@kb/shared';
import { diffFileCost, splitIntoBatches } from './budget';
import { adminUserIds, type EngineNotifier, type EngineRegistry } from './engine-registry';
import { writeAudit } from '../sync/audit';

/** `ai_error` 落库上限：页面要能一眼看完原因，超长（如整段 stack）截断 */
const AI_ERROR_MAX = 500;

export interface AiReviewDeps {
  ds: DataSource;
  /**
   * 按项目取引擎注册表。
   *
   * 为什么是**工厂**而不是一个 `EngineRegistry` 实例：`EngineContext` 把 `workdir`/`projectId`
   * 钉在构造期（`ClaudeHeadlessReviewer` 的 codegraph 索引目录就是它），一个进程级单例只能服务
   * 其中一个项目；而每次任务新建一个注册表又会让 T18 的「连续 2 次探测失败才降级」计数每次归零
   * ⇒ 降级永不触发、告警面变成死代码。按项目记忆化（见 `AiReviewWorkerService.registryFor`）
   * 同时满足两者：同一项目跨任务共享降级状态，不同项目互不串味。
   */
  engines: (projectId: number, workdir: string) => EngineRegistry;
  contextProvider: (input: ReviewInput, workdir: string) => Promise<ContextSnippet[]>;
  /** 取一个 revision 的结构化 diff（生产用 `SvnClient.diff` + `parseUnifiedDiff` + `toProjectRelativePath`） */
  loadDiff: (projectId: number, revision: number) => Promise<DiffFile[]>;
  /** 告警面：复用 T18 的 `EngineNotifier` 最小面，生产接 `NotifyProcessor` */
  notify: EngineNotifier;
}

export interface AiReviewResult {
  state: AiState;
  /** 本次**写出**的评论条数（幂等早退时为该评审已有的 AI 评论数） */
  findings: number;
  error?: string;
  /** 分批路径回执的批次摘要（单次路径不带）；job 层不需要为此新分支——只透传 */
  batches?: AiBatchSummary;
}

/** 评审 + 项目 + 产品 + 提交影响面的一次性投影（AI 初审需要的全部输入） */
interface ReviewRow {
  id: number;
  revision: number;
  ai_state: AiState;
  ai_engine: string | null;
  project_id: number;
  project_name: string;
  project_slug: string;
  product_slug: string;
  ai_review_enabled: boolean;
  impact: CommitImpact | null;
}

/**
 * AI 初审的编排层（design §5.3）：把 T17/T18 的引擎真正接到生产路径上——
 * 按项目配置选引擎 → 探测 → 组输入 → 出意见 → 落 `review_comments`（`source='ai'`）。
 *
 * ## 三条纪律
 *
 * 1. **幂等靠状态，不靠 jobId**：`ai_state === 'done'` 早退。入队侧**不能**设 `ai-review:<id>`
 *    这样的自定义 jobId（2 段冒号 ⇒ bullmq 抛 `Custom Id cannot contain :`），所以重复投递
 *    只能由本层自己挡住。`unavailable` **不早退**——上次降级留下的状态不该让这次也不再试。
 * 2. **失败绝不阻塞评审**：任何一步抛错都收口成 `ai_state='unavailable'` + `ai_error`（前 500 字）
 *    + admin 告警 + `ai/error` 审计。评审本身照常等人处理（spec `ai-reviewer` 场景「引擎故障降级」）。
 *    这里**不吞 DB 级异常**：连 UPDATE 都写不进去时向上抛，由 worker 的 `failed` 面留日志——
 *    「降级也没记下来」比「任务失败」更需要被看到。
 *    但「探不通」**不等于**「初审完不成」：设计 §5.2 要求「连续失败**自动回退默认引擎**」，
 *    回退由 `EngineRegistry.get()` 实现，所以本层先 `probe` 判健康、再以 `get()` 的返回**为准**
 *    （见 `run()` 里的分支说明）——只有无路可退时才落 unavailable。
 * 3. **告警去重、审计不去重**：同一条告警（同原因同引擎）进程内只发一次，审计按次数记（见 `degrade`）。
 * 4. **AI 无状态变更权**：本处理器不调用 transition()：AI 无状态变更权（设计 §5.3）。
 *    `status` / `decided_at` / `decided_by` 在任何路径下都不出现在本文件的写语句里。
 *
 * 落库的**字段语义与 T14 的 `ReviewCommentsService.addAi` 完全一致**（worker 不能调 api，
 * 因此这里是同一套语义的第二条写入路径）：`author_id=NULL`、`source='ai'`、`engine` 必填、
 * `path`/`line` 同空或同非空、`body = [severity] message` + 可选 `\n\n证据：<evidence>`。
 * 两条路径的产物必须逐字一致——同一份 AI 意见不该因为「谁写的」而在评审页上长得不一样。
 */
export class AiReviewProcessor {
  private readonly ds: DataSource;
  private readonly deps: AiReviewDeps;
  private readonly cfg: PlatformConfig;
  /**
   * 已发过告警的「原因 + 引擎」组合（**进程内**，不落库、不跨进程——与 T18 的 `fallbackAlerted`
   * 同一条纪律：重启 worker 即重新提醒一次）。上限是两个 reason × 引擎词表，不会增长。
   */
  private readonly alerted = new Set<string>();

  constructor(deps: AiReviewDeps) {
    this.ds = deps.ds;
    this.deps = deps;
    // 与其它处理器同款：配置在构造期读一次（productsRoot 决定 workdir，进程级不变）
    this.cfg = loadPlatformConfig(process.cwd());
  }

  /**
   * 跑一次初审。**不抛业务错误**：引擎故障、diff 取不到、项目没开 AI 都在返回里说明。
   *
   * `opts` 是评审页「重新初审」的手动重跑面（缺省即自动路径，行为不变）：
   * `engine` 指定本次引擎（覆盖项目配置），`force` 绕过 `done` 幂等闸——同一笔评审
   * 换引擎再跑是用户的明确意志，重跑后该引擎旧意见整组替换（见 `writeComments`）。
   */
  async run(reviewId: number, opts: { engine?: string; force?: boolean } = {}): Promise<AiReviewResult> {
    const startedAt = Date.now();
    const row = await this.review(reviewId);
    if (!row) {
      // 评审行不存在（并发清理把它删了）：没有可写的目标，也不是故障，静默收手
      return { state: 'unavailable', findings: 0 };
    }

    // 幂等：重复投递不重复写评论（「没找到问题」也是 done，见下）。手动重跑（force）例外。
    // partial 与 done 同为「已有结论」终态：成功批意见已落库，重跑必须走 force（design §4.4）
    if ((row.ai_state === 'done' || row.ai_state === 'partial') && !opts.force) {
      const existing = await this.aiCommentCount(reviewId);
      logInfo('ai', `初审跳过（幂等早退）：评审 ${reviewId} 已 ${row.ai_state}，已有 ${existing} 条 AI 意见`);
      return { state: row.ai_state, findings: existing };
    }

    if (!row.ai_review_enabled) {
      const error = '项目未启用 AI 初审';
      logWarn('ai', `初审跳过：评审 ${reviewId}（项目 ${row.project_id}）未启用 AI 初审`);
      await this.markUnavailable(reviewId, error);
      return { state: 'unavailable', findings: 0, error };
    }

    try {
      // 引擎名按**当前项目配置**落一次：评审建好之后管理员可能改过 ai_engine，
      // `reviews.ai_engine` 是 T13 建评审时的快照，不能代表这次初审用的是谁。
      // 手动重跑（opts.engine）优先——「这次到底用谁」以用户的明确意志为准。
      const requested = opts.engine ?? row.ai_engine ?? '';
      logInfo(
        'ai',
        `初审开始：评审 ${reviewId}（项目 ${row.project_id} ${row.project_slug}，r${row.revision}，` +
          `引擎 ${requested}${opts.force ? '，force 重跑' : ''}）`,
      );
      await this.ds.query(`UPDATE reviews SET ai_engine=$2 WHERE id=$1`, [reviewId, requested]);

      const workdir = projectWorkdir(this.cfg.productsRoot, row.product_slug, row.project_slug);
      const registry = this.deps.engines(row.project_id, workdir);

      // 探测 + 取引擎：**`get()` 才是「这次实际该用哪个引擎」的唯一事实源**（设计 §5.2 的
      // 「连续失败自动回退默认引擎」就实现在它里面）。因此 `probe.ok === false` **不再直接等于**
      // unavailable——探不通只说明「想要的那个引擎不可用」，还得看注册表有没有把它换成别的：
      //   - 换成了别的（`reviewer.engine !== requested`）⇒ 走回退，**初审继续工作**（这是设计要的）；
      //   - 没换成（`reviewer.engine === requested`，例如配置的就是默认引擎而它也不健康）
      //     ⇒ 无路可退，才落 unavailable。
      const probe = await registry.probe(requested);
      const reviewer = registry.get(requested);
      if (!probe.ok && reviewer.engine === requested) {
        return await this.degrade(row, `引擎不可用：${requested}`, 'engine-unavailable');
      }
      if (reviewer.engine !== requested) {
        logWarn(
          'ai',
          `评审 ${reviewId} 引擎回退生效：请求 ${requested}，实际 ${reviewer.engine}` +
            `${probe.ok ? '（降级粘滞）' : '（探测失败）'}`,
        );
      }
      const diff = await this.deps.loadDiff(row.project_id, row.revision);
      // 分批决策点（design §4.1）：摊平总量（与 splitIntoBatches 同一成本模型）超单批阈值才进
      // 分批；不超走下面的单次路径**逐行不动**——小提交零影响由代码路径分离保证，不靠运行时等价。
      const totalCost = diff.reduce((n, f) => n + diffFileCost(f), 0);
      if (totalCost > this.cfg.ai.diffBudget) {
        return await this.runBatched(row, reviewer, diff, workdir);
      }
      const base: ReviewInput = {
        diff,
        // 影响面没算出来（NULL）时退成 unavailable：prompt 里会显示成「（无影响面信息）」，
        // 而不是一段看起来像「这个提交没影响任何符号」的空表
        impact: row.impact ?? { level: 'unavailable', computed_at: new Date().toISOString(), files: [] },
        context: [],
        projectId: row.project_id,
      };
      const ctxStartedAt = Date.now();
      const context = await this.deps.contextProvider(base, workdir);
      logInfo('ai', `评审 ${reviewId} 上下文检索完成：${context.length} 条片段，耗时 ${Date.now() - ctxStartedAt}ms`);
      const input: ReviewInput = { ...base, context };

      const findings = await reviewer.review(input);
      const written = await this.writeComments(reviewId, reviewer.engine, findings);
      // findings 为 0 也记 done：「AI 看过了，没问题」是合法结果，与「没看成」是两件事
      await this.markDone(reviewId);
      logInfo(
        'ai',
        `初审终态 done：评审 ${reviewId} 引擎 ${reviewer.engine} 写出 ${written} 条意见，总耗时 ${Date.now() - startedAt}ms`,
      );
      return { state: 'done', findings: written };
    } catch (e) {
      return await this.degrade(row, errorText(e).slice(0, AI_ERROR_MAX), 'ai-review-failed');
    }
  }

  /**
   * 分批路径（design §4.2-4.4）：路径排序贪心装箱 → 逐批构造 ReviewInput（impact/context
   * 按批切片跟随）→ 成功批 findings 收尾一次落库（writeComments 同引擎整组替换语义原样复用）。
   * 引擎内部既有重试（两引擎各 ×2）已在引擎里做，编排层不重试整批：失败记 failed[index] 继续。
   * 进程中途崩溃时已成功批不落库，由 BullMQ job 重试（attempts: 3）整体重跑补齐——与现状
   * all-or-nothing 同构（design §4.3 取舍）。
   */
  private async runBatched(row: ReviewRow, reviewer: AIReviewer, diff: DiffFile[], workdir: string): Promise<AiReviewResult> {
    const threshold = this.cfg.ai.diffBudget;
    const maxBatches = this.cfg.ai.reviewMaxBatches;
    const { batches, uncovered } = splitIntoBatches(diff, threshold, maxBatches);
    // 「被截断地看了」≠「未覆盖」：单文件超预算的路径另记 oversized（design §3.4）
    const oversized = diff.filter((f) => diffFileCost(f) > threshold).map((f) => f.path);
    const summary: AiBatchSummary = {
      threshold, maxBatches, batches: batches.length, succeeded: 0, failed: [], uncovered, oversized,
    };
    const merged: Finding[] = [];

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const paths = new Set(batch.map((f) => f.path));
      // 影响面按批过滤（CommitImpact.files 天然按文件组织）；impact=NULL 透传合成 unavailable
      // 形态（与单次路径同款）；每批各享全部段落预算（KB_AI_IMPACT/CONTEXT_BUDGET 等口径不变）
      const impact = row.impact
        ? { ...row.impact, files: row.impact.files.filter((f) => paths.has(f.path)) }
        : { level: 'unavailable' as const, computed_at: new Date().toISOString(), files: [] };
      try {
        const base: ReviewInput = { diff: batch, impact, context: [], projectId: row.project_id };
        const input: ReviewInput = { ...base, context: await this.deps.contextProvider(base, workdir) };
        merged.push(...(await reviewer.review(input)));
        summary.succeeded += 1;
      } catch (e) {
        // 前 200 字符够排查（整段 stack 不进 jsonb；终态 ai_error 另有 AI_ERROR_MAX 截断）
        summary.failed.push({ index: i, error: errorText(e).slice(0, 200) });
      }
    }

    if (summary.failed.length === 0) {
      const written = await this.writeComments(row.id, reviewer.engine, merged);
      await this.markDone(row.id, summary);
      logInfo(
        'ai',
        `初审终态 done（分批 ${summary.batches} 批）：评审 ${row.id} 引擎 ${reviewer.engine} ` +
          `写出 ${written} 条意见${uncovered.length > 0 ? `，${uncovered.length} 个文件未覆盖` : ''}`,
      );
      return { state: 'done', findings: written, batches: summary };
    }
    if (summary.succeeded === 0) {
      // 全部批次失败 = 引擎不可用：走既有 degrade 三段收口（告警去重 + 审计不去重，design §4.4）
      return await this.degrade(row, (summary.failed[0]?.error ?? '').slice(0, AI_ERROR_MAX), 'ai-review-failed');
    }

    // partial：成功批意见照常落库（收尾一次整组替换）；**不发 alert**——告警面向「需要管理员
    // 出手」的故障（引擎不可用），部分批失败是可自愈的增强面降级，页面标注即可（design §12）
    const written = await this.writeComments(row.id, reviewer.engine, merged);
    const error = summary.failed
      .map((f) => `第 ${f.index + 1}/${summary.batches} 批失败：${f.error}`)
      .join('；')
      .slice(0, AI_ERROR_MAX);
    logWarn('ai', `初审终态 partial：评审 ${row.id} ${summary.succeeded}/${summary.batches} 批成功（${error}）`);
    await this.markPartial(row.id, error, summary);
    try {
      await writeAudit(this.ds, row.project_id, 'ai', 'error', {
        reason: 'ai-review-partial', reviewId: row.id, batches: summary.batches, failed: summary.failed,
      });
    } catch (e) {
      logWarn('ai', `项目 ${row.project_id} 初审 partial 审计未写入：${errorText(e)}`);
    }
    return { state: 'partial', findings: written, error, batches: summary };
  }

  /** 评审 + 项目 + 产品 + 影响面（一条 SQL 取全，避免「评审行存在但项目已被删」这类中间态） */
  private async review(reviewId: number): Promise<ReviewRow | null> {
    const rows = (await this.ds.query(
      // `ai_engine` 取的是 **projects** 的当前配置，不是 `reviews.ai_engine`（T13 建评审时的快照）：
      // 管理员改过引擎之后重投的初审必须按新配置走，否则「改了配置也不生效」且页面显示的还是旧引擎
      `SELECT r.id, r.revision, r.ai_state,
              p.ai_engine, p.id AS project_id, p.name AS project_name, p.slug AS project_slug,
              p.ai_review_enabled, pr.slug AS product_slug, c.impact
         FROM reviews r
         JOIN projects p ON p.id = r.project_id
         JOIN products pr ON pr.id = p.product_id
         LEFT JOIN commits c ON c.project_id = r.project_id AND c.revision = r.revision
        WHERE r.id = $1`,
      [reviewId],
    )) as ReviewRow[];
    return rows[0] ?? null;
  }

  /**
   * 逐条落库 AI 意见。
   *
   * **整批一个事务**（与 T14 的 `addAi` 同款）：findings 是「一次初审的结论集」，
   * 半截落库会让评审页显示一份不完整的 AI 判定，比整批失败更难排查。
   * 写入用实体仓储的 `insert`——裸 `query()` 对 INSERT 也回 `[rows, rowCount]` 二元组，
   * 很容易写成「拿二元组当行用」；仓储的返回值是显式的写入契约。
   */
  private async writeComments(reviewId: number, engine: string, findings: Finding[]): Promise<number> {
    await this.ds.transaction(async (mgr) => {
      // 同引擎整组替换（换引擎对比的配套语义）：重跑同一引擎不再堆叠重复意见；「看过了，
      // 没问题」（findings 为空）同样要替换——上一轮的 findings 不能冒充这一轮的结论。
      // **另一引擎**的意见不动：两个引擎的结论在同一笔评审里并存，页面上各自带引擎标签供对比。
      await mgr.query(
        `DELETE FROM review_comments WHERE review_id=$1 AND source='ai' AND engine=$2`,
        [reviewId, engine],
      );
      if (findings.length === 0) return;
      const repo = mgr.getRepository(ReviewCommentEntity);
      for (const finding of findings) {
        const anchor = anchorOf(finding);
        await repo.insert({
          reviewId,
          path: anchor.path,
          line: anchor.line,
          body: composeBody(finding),
          // AI 评论没有作者：`ck_review_comments_source` 要求 source='ai' ⇔ author_id IS NULL
          authorId: null,
          source: 'ai',
          engine,
        });
      }
    });
    return findings.length;
  }

  /** 已落库的 AI 评论条数（幂等早退时回报用，别拿 0 冒充「没意见」） */
  private async aiCommentCount(reviewId: number): Promise<number> {
    const rows = (await this.ds.query(
      `SELECT count(*)::int AS n FROM review_comments WHERE review_id=$1 AND source='ai'`,
      [reviewId],
    )) as Array<{ n: number }>;
    return rows[0]?.n ?? 0;
  }

  /** 降级收口：落状态 → 告警 → 审计。三条到达路径互相独立，一条失败不带另一条走 */
  private async degrade(row: ReviewRow, error: string, reason: 'engine-unavailable' | 'ai-review-failed'): Promise<AiReviewResult> {
    logWarn('ai', `初审终态 unavailable：评审 ${row.id}（项目 ${row.project_id} r${row.revision}）${reason}：${error}`);
    await this.markUnavailable(row.id, error);

    // 告警**去重**（进程内，按「原因 + 引擎」）：同一条告警只发一次。
    // 引擎长期不可用时，每个评审各发一条 alert 会很快把 admin 收件箱刷满——「反而没人看」正是
    // T18 给降级告警设闸时写下的理由（`reportFallback` 的 fallbackAlerted），这里沿用同一条纪律。
    // 审计**不去重**：审计是给排查用的，按次数记录才看得出「坏了多久、影响多少条评审」。
    // 键里带 reason 而不是只按引擎：一次瞬时故障（如 diff 取不到）不该把后来的**引擎故障**告警吞掉。
    const alertKey = `${reason}:${row.ai_engine ?? ''}`;
    if (!this.alerted.has(alertKey)) {
      // 先置位再发（与 T18 同款）：告警面自己故障时不再无限重试同一条，收件箱的「只发一次」是硬语义
      this.alerted.add(alertKey);
      try {
        await this.deps.notify.notifyUsers(
          row.project_id,
          await adminUserIds(this.ds, row.project_id),
          {
            title: `AI 初审失败：${row.project_name} r${row.revision}`,
            markdown:
              `项目「${row.project_name}」提交 r${row.revision} 的 AI 初审未能完成，评审本身不受影响。\n\n` +
              `原因：${error}\n\n可在评审页查看该评审的 AI 状态。`,
            // alert：引擎故障不受静默时段限制（design §3.5），否则告警会在夜里被默默吃掉
            level: 'alert',
          },
          `/reviews/${row.id}`,
        );
      } catch (e) {
        logWarn('ai', `项目 ${row.project_id} 初审降级告警未送出：${errorText(e)}`);
      }
    }

    try {
      await writeAudit(this.ds, row.project_id, 'ai', 'error', {
        reason,
        reviewId: row.id,
        engine: row.ai_engine,
        message: error,
      });
    } catch (e) {
      logWarn('ai', `项目 ${row.project_id} 初审降级审计未写入：${errorText(e)}`);
    }

    return { state: 'unavailable', findings: 0, error };
  }

  // 本处理器不调用 transition()：AI 无状态变更权（设计 §5.3）。
  // 下面两条只写 ai_*（ai_state / ai_engine / ai_error），评审状态与决策人一概不碰。

  private async markDone(reviewId: number, batch: AiBatchSummary | null = null): Promise<void> {
    // 单次路径（不传 batch）SQL 与既有逐字一致：小提交零影响钉死在「不含 ai_batch 列」上
    //（spec：单次路径不得出现 ai_batch）。分批路径写本次摘要（jsonb，整对象覆盖）。
    if (batch === null) {
      await this.ds.query(`UPDATE reviews SET ai_state='done', ai_error=NULL WHERE id=$1`, [reviewId]);
      return;
    }
    await this.ds.query(
      `UPDATE reviews SET ai_state='done', ai_error=NULL, ai_batch=$2 WHERE id=$1`,
      [reviewId, JSON.stringify(batch)],
    );
  }

  /** partial 终态：ai_error 标注失败批，ai_batch 带完整摘要（design §4.4） */
  private async markPartial(reviewId: number, error: string, batch: AiBatchSummary): Promise<void> {
    await this.ds.query(
      `UPDATE reviews SET ai_state='partial', ai_error=$2, ai_batch=$3 WHERE id=$1`,
      [reviewId, error, JSON.stringify(batch)],
    );
  }

  private async markUnavailable(reviewId: number, error: string): Promise<void> {
    // ai_batch=NULL：force 重跑从 partial 转全失败时，不留上一轮的 partial 标注（场景①「批次按本次重算」）
    await this.ds.query(
      `UPDATE reviews SET ai_state='unavailable', ai_error=$2, ai_batch=NULL WHERE id=$1`,
      [reviewId, error],
    );
  }
}

/**
 * 锚点归一化：`path`/`line` 必须**同空或同非空**（`ck_review_comments_anchor` 是双向等式）。
 *
 * 只清一边（比如把空串 path 写成 NULL 却留着 line）会被 PG 直接拒绝，整批评论回滚 ⇒
 * 这次初审白跑一趟。所以缺任一边就整体退化成「整体意见」（`line=null` 是合法值：命名风格、
 * 缺测试这类意见本来就没有行锚点）。
 */
function anchorOf(finding: Finding): { path: string | null; line: number | null } {
  const path = finding.path?.trim() ?? '';
  return path && finding.line !== null ? { path, line: finding.line } : { path: null, line: null };
}

/**
 * 评论正文：`[severity] message` + 可选 `\n\n证据：<evidence>`。
 *
 * **与 T14 的 `composeAiBody` 逐字一致**——这里刻意不采用 T19 简报字面的 `body = message`，
 * 三条理由（协调者已裁决维持本实现）：
 * 1. 简报同一句的硬约束是「字段语义与 T14 的 `addAi` **完全一致**」，body 是字段之一；
 * 2. `review_comments` **没有 severity 独立列**（只有 review_id/path/line/body/author_id/source/engine）
 *    ⇒ 照简报字面只写 message 会**静默丢掉严重度**，页面上的告警强度随之消失；
 * 3. 前端只渲染 `body` 一个文本块（T14 结论），严重度没有第二个落点。
 * 两条 AI 写入路径的产物必须逐字一致：同一份意见不该因为「谁写的」而在评审页上长得不一样。
 * `severity` 的词表校验在引擎侧的 `parseFindings` 已做过，这里不重复造一份词表。
 */
function composeBody(finding: Finding): string {
  const head = `[${finding.severity}] ${finding.message.trim()}`;
  const evidence = finding.evidence?.trim();
  return evidence ? `${head}\n\n证据：${evidence}` : head;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
