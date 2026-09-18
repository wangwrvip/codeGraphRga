import type { DataSource } from 'typeorm';
import { ReviewCommentEntity } from '@kb/db';
import {
  loadPlatformConfig,
  projectWorkdir,
  type AiState,
  type CommitImpact,
  type ContextSnippet,
  type DiffFile,
  type Finding,
  type PlatformConfig,
  type ReviewInput,
} from '@kb/shared';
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
 * 3. **AI 无状态变更权**：本处理器不调用 transition()：AI 无状态变更权（设计 §5.3）。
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

  constructor(deps: AiReviewDeps) {
    this.ds = deps.ds;
    this.deps = deps;
    // 与其它处理器同款：配置在构造期读一次（productsRoot 决定 workdir，进程级不变）
    this.cfg = loadPlatformConfig(process.cwd());
  }

  /**
   * 跑一次初审。**不抛业务错误**：引擎故障、diff 取不到、项目没开 AI 都在返回里说明。
   */
  async run(reviewId: number): Promise<AiReviewResult> {
    const row = await this.review(reviewId);
    if (!row) {
      // 评审行不存在（并发清理把它删了）：没有可写的目标，也不是故障，静默收手
      return { state: 'unavailable', findings: 0 };
    }

    // 幂等：重复投递不重复写评论（「没找到问题」也是 done，见下）
    if (row.ai_state === 'done') return { state: 'done', findings: await this.aiCommentCount(reviewId) };

    if (!row.ai_review_enabled) {
      const error = '项目未启用 AI 初审';
      await this.markUnavailable(reviewId, error);
      return { state: 'unavailable', findings: 0, error };
    }

    try {
      // 引擎名按**当前**项目配置重算：评审建好之后管理员可能改过 ai_engine，
      // `reviews.ai_engine` 是 T13 建评审时的快照，不能代表这次初审用的是谁
      await this.ds.query(`UPDATE reviews SET ai_engine=$2 WHERE id=$1`, [reviewId, row.ai_engine]);

      const workdir = projectWorkdir(this.cfg.productsRoot, row.product_slug, row.project_slug);
      const registry = this.deps.engines(row.project_id, workdir);

      // 探测先行：探不通就别把这次初审判给一个已经坏掉的引擎（白等一次超时，且降级更晚被发现）
      const probe = await registry.probe(row.ai_engine ?? '');
      if (!probe.ok) return await this.degrade(row, `引擎不可用：${row.ai_engine ?? ''}`, 'engine-unavailable');

      const reviewer = registry.get(row.ai_engine ?? '');
      const base: ReviewInput = {
        diff: await this.deps.loadDiff(row.project_id, row.revision),
        // 影响面没算出来（NULL）时退成 unavailable：prompt 里会显示成「（无影响面信息）」，
        // 而不是一段看起来像「这个提交没影响任何符号」的空表
        impact: row.impact ?? { level: 'unavailable', computed_at: new Date().toISOString(), files: [] },
        context: [],
        projectId: row.project_id,
      };
      const input: ReviewInput = { ...base, context: await this.deps.contextProvider(base, workdir) };

      const findings = await reviewer.review(input);
      const written = await this.writeComments(reviewId, reviewer.engine, findings);
      // findings 为 0 也记 done：「AI 看过了，没问题」是合法结果，与「没看成」是两件事
      await this.markDone(reviewId);
      return { state: 'done', findings: written };
    } catch (e) {
      return await this.degrade(row, errorText(e).slice(0, AI_ERROR_MAX), 'ai-review-failed');
    }
  }

  /** 评审 + 项目 + 产品 + 影响面（一条 SQL 取全，避免「评审行存在但项目已被删」这类中间态） */
  private async review(reviewId: number): Promise<ReviewRow | null> {
    const rows = (await this.ds.query(
      `SELECT r.id, r.revision, r.ai_state, r.ai_engine,
              p.id AS project_id, p.name AS project_name, p.slug AS project_slug,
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
    if (findings.length === 0) return 0;

    await this.ds.transaction(async (mgr) => {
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
    await this.markUnavailable(row.id, error);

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
      console.warn(`[ai] 项目 ${row.project_id} 初审降级告警未送出：${errorText(e)}`);
    }

    try {
      await writeAudit(this.ds, row.project_id, 'ai', 'error', {
        reason,
        reviewId: row.id,
        engine: row.ai_engine,
        message: error,
      });
    } catch (e) {
      console.warn(`[ai] 项目 ${row.project_id} 初审降级审计未写入：${errorText(e)}`);
    }

    return { state: 'unavailable', findings: 0, error };
  }

  // 本处理器不调用 transition()：AI 无状态变更权（设计 §5.3）。
  // 下面两条只写 ai_*（ai_state / ai_engine / ai_error），评审状态与决策人一概不碰。

  private async markDone(reviewId: number): Promise<void> {
    await this.ds.query(`UPDATE reviews SET ai_state='done', ai_error=NULL WHERE id=$1`, [reviewId]);
  }

  private async markUnavailable(reviewId: number, error: string): Promise<void> {
    await this.ds.query(`UPDATE reviews SET ai_state='unavailable', ai_error=$2 WHERE id=$1`, [reviewId, error]);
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
 * 与 T14 的 `composeAiBody` 逐字一致（`severity` 没有独立列，前端只渲染一个文本块；
 * 两条 AI 写入路径的产物必须长得一样）。`severity` 的词表校验在引擎侧的 `parseFindings`
 * 已做过，这里不重复造一份词表。
 */
function composeBody(finding: Finding): string {
  const head = `[${finding.severity}] ${finding.message.trim()}`;
  const evidence = finding.evidence?.trim();
  return evidence ? `${head}\n\n证据：${evidence}` : head;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
