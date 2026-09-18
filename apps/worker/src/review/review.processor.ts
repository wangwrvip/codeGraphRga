import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import {
  loadPlatformConfig,
  reviewTimeoutJobId,
  type AiEngine,
  type AiReviewJobData,
  type PlatformConfig,
  type ReviewTimeoutJobData,
} from '@kb/shared';
import type { NotifyProcessor } from '../notify/notify.processor';
import { writeAudit } from '../sync/audit';
import { routeReviewers, type RouteRow } from './routing';

/** review-timeout 队列的 job 名（T13 消费） */
export const REVIEW_TIMEOUT_JOB_NAME = 'timeout';
/** ai-review 队列的 job 名（T19 消费）：T19 装配消费者时从这里取，避免字符串两处漂移 */
export const AI_REVIEW_JOB_NAME = 'ai-review';

export interface ReviewDeps {
  ds: DataSource;
  /** 指派通知走 T10 的定向投递面（不查订阅表、不向订阅者扩散） */
  notify: NotifyProcessor;
  timeoutQueue: Queue<ReviewTimeoutJobData>;
  /** AI 初审判定面；T19 之前恒为 null（那时评审照建，只是不排 AI 任务） */
  aiQueue: Queue<AiReviewJobData> | null;
}

export interface ReviewRunResult {
  /** 本批**新建**的评审 id */
  created: number[];
  /** 本批撞上 (project_id, revision) 唯一约束、已存在的评审 id（不重复建、不重复通知） */
  existing: number[];
  /** 项目未开启自动评审 → 整批跳过（`created`/`existing` 都为空） */
  skipped: boolean;
}

/** projects 行投影：本处理器真正读到的列 */
interface ProjectRow {
  id: number;
  name: string;
  auto_review: boolean;
  default_reviewer_ids: number[] | null;
  review_timeout_hours: number | null;
  review_escalate_hours: number | null;
  ai_review_enabled: boolean;
  ai_engine: AiEngine;
}

/** 小时 → 毫秒：负数/NaN 一律夹到 0（bullmq 对负 delay 直接抛，且「立刻提醒」比「永不提醒」更接近意图） */
function hoursToMs(hours: number): number {
  return Number.isFinite(hours) && hours > 0 ? hours * 3600e3 : 0;
}

/**
 * 自动建评审的编排层（design §3.3 / §4.5）：路由 → 建评审 → 排超时 → 指派通知 → 排 AI 初审。
 *
 * 三条纪律：
 * 1. **幂等靠唯一约束**：`ON CONFLICT (project_id, revision) DO NOTHING RETURNING id` 是唯一入口，
 *    冲突即「已存在」。先 SELECT 再 INSERT 在并发（hook + 轮询同一批）下会建出两条。
 * 2. **副作用只发生在真的新建时**：指派通知、两个 delayed job、AI 入队都挂在 `RETURNING id` 上，
 *    重复跑不会二次骚扰评审人（重试/多实例安全）。
 * 3. **降级不倒挂**：没有路由 → 项目默认评审人；连默认都没有 → 空指派数组照样建评审。
 *    「没人可指派」不是不建评审的理由，评审本身是这条提交存在的证据。
 */
export class ReviewProcessor {
  private readonly ds: DataSource;
  private readonly notify: NotifyProcessor;
  private readonly timeoutQueue: Queue<ReviewTimeoutJobData>;
  private readonly aiQueue: Queue<AiReviewJobData> | null;
  private readonly cfg: PlatformConfig;

  constructor(deps: ReviewDeps) {
    this.ds = deps.ds;
    this.notify = deps.notify;
    this.timeoutQueue = deps.timeoutQueue;
    this.aiQueue = deps.aiQueue;
    // 与 ImpactProcessor/NotifyProcessor 同款：配置在构造期读一次（进程级不变）
    this.cfg = loadPlatformConfig(process.cwd());
  }

  /** 处理一批 revision。项目不存在 → 整批跳过（reviews 的外键会拒绝写入） */
  async runBatch(projectId: number, revisions: number[], batchId: string): Promise<ReviewRunResult> {
    const project = await this.project(projectId);
    if (!project) {
      console.warn(`[review] 项目 ${projectId} 不存在，跳过批次 ${batchId}`);
      return { created: [], existing: [], skipped: true };
    }
    if (!project.auto_review) {
      await this.audit(projectId, { reason: 'auto_review_disabled', batchId });
      return { created: [], existing: [], skipped: true };
    }

    const routes = await this.routes(projectId);
    const created: number[] = [];
    const existing: number[] = [];

    for (const revision of revisions) {
      const files = await this.changedFiles(projectId, revision);
      // `?? ` 而不是 `||`：routeReviewers 的 `[]` 是「这条规则明确指派给零人」，
      // 与 `null`（没配路由，回落项目默认）语义不同，不能被 falsy 判断合并掉
      const assignees = routeReviewers(routes, files) ?? project.default_reviewer_ids ?? [];

      const inserted = (await this.ds.query(
        `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state, ai_engine)
         VALUES ($1,$2,'pending',$3,$4,$5,$6)
         ON CONFLICT (project_id, revision) DO NOTHING
         RETURNING id`,
        [
          projectId,
          revision,
          assignees,
          project.default_reviewer_ids,
          project.ai_review_enabled ? 'pending' : 'unavailable',
          project.ai_engine,
        ],
      )) as Array<{ id: number }>;

      const id = inserted[0]?.id;
      if (id === undefined) {
        const rows = (await this.ds.query(`SELECT id FROM reviews WHERE project_id=$1 AND revision=$2`, [
          projectId,
          revision,
        ])) as Array<{ id: number }>;
        if (rows[0]) existing.push(rows[0].id);
        continue;
      }

      created.push(id);
      await this.scheduleTimeouts(project, id);
      await this.notifyAssignees(project, id, revision, assignees);
      await this.enqueueAi(project, id);
    }

    return { created, existing, skipped: false };
  }

  /**
   * 预排两个 delayed job：`remind` 在时限到达时提醒评审人，`escalate` 在 (时限 + 升级时限)
   * 到达时升级提醒 admin。**两个都要排**，因为终态时要靠 jobId 把两个都定点移除——只排一个
   * 的话另一个（升级）会在评审早已定稿后照常炸出来。
   *
   * 未配 `review_escalate_hours` 时升级点 = 提醒点再过**一个时限**（默认 24h ⇒ 48h）：
   * 不把升级降级成「和提醒同时炸」——那样 admin 会被同一条评审连打两次。
   */
  private async scheduleTimeouts(project: ProjectRow, reviewId: number): Promise<void> {
    const timeoutHours = project.review_timeout_hours ?? this.cfg.review.defaultTimeoutHours;
    const escalateHours = project.review_escalate_hours ?? timeoutHours;

    await this.timeoutQueue.add(
      REVIEW_TIMEOUT_JOB_NAME,
      { reviewId, escalate: false },
      { jobId: reviewTimeoutJobId(reviewId, 'remind'), delay: hoursToMs(timeoutHours), removeOnComplete: true },
    );
    await this.timeoutQueue.add(
      REVIEW_TIMEOUT_JOB_NAME,
      { reviewId, escalate: true },
      { jobId: reviewTimeoutJobId(reviewId, 'escalate'), delay: hoursToMs(timeoutHours + escalateHours), removeOnComplete: true },
    );
  }

  /** 指派通知：没人可指派就完全不发（空收件人的定向通知只会白写一条审计） */
  private async notifyAssignees(project: ProjectRow, reviewId: number, revision: number, assignees: number[]): Promise<void> {
    if (assignees.length === 0) return;
    await this.notify.notifyUsers(
      project.id,
      assignees,
      {
        title: `指派评审：${project.name} r${revision}`,
        markdown: `项目「${project.name}」的提交 r${revision} 已指派给你评审，请在评审页确认。`,
        level: 'info',
      },
      `/reviews/${reviewId}`,
    );
  }

  /**
   * AI 初审判定入队。
   *
   * **不设自定义 jobId**：`aiReviewJobId(reviewId)` 是 2 段冒号，bullmq 会直接抛
   * `Custom Id cannot contain :`（见 dto.ts 的契约注释与 watch.int.spec 的实证）。
   * 幂等由上面那条唯一约束保证：只有**真的新建**的评审才会走到这里，重试不会再入队。
   */
  private async enqueueAi(project: ProjectRow, reviewId: number): Promise<void> {
    if (!this.aiQueue || !project.ai_review_enabled) return;
    await this.aiQueue.add(AI_REVIEW_JOB_NAME, { reviewId }, { removeOnComplete: true });
  }

  private async project(projectId: number): Promise<ProjectRow | null> {
    const rows = (await this.ds.query(
      `SELECT id, name, auto_review, default_reviewer_ids, review_timeout_hours, review_escalate_hours,
              ai_review_enabled, ai_engine
         FROM projects WHERE id=$1`,
      [projectId],
    )) as ProjectRow[];
    return rows[0] ?? null;
  }

  /** 路由规则：`ORDER BY priority, id` 就是 routeReviewers 要的「平局按 id 升序」入参顺序 */
  private async routes(projectId: number): Promise<RouteRow[]> {
    const rows = (await this.ds.query(
      `SELECT pattern, reviewer_ids, priority FROM review_routes WHERE project_id=$1 ORDER BY priority, id`,
      [projectId],
    )) as Array<{ pattern: string; reviewer_ids: number[]; priority: number }>;
    return rows.map((r) => ({ pattern: r.pattern, reviewerIds: r.reviewer_ids ?? [], priority: r.priority }));
  }

  /** commits.changed_files 已是**项目相对路径**（写入时由 svn-path 归一），直接喂路由匹配 */
  private async changedFiles(projectId: number, revision: number): Promise<string[]> {
    const rows = (await this.ds.query(`SELECT changed_files FROM commits WHERE project_id=$1 AND revision=$2`, [
      projectId,
      revision,
    ])) as Array<{ changed_files: string[] | null }>;
    return rows[0]?.changed_files ?? [];
  }

  /** 审计失败不得打断建评审（与 NotifyProcessor.audit 同款兜底） */
  private async audit(projectId: number, detail: Record<string, unknown>): Promise<void> {
    try {
      await writeAudit(this.ds, projectId, 'review', 'info', detail);
    } catch (e) {
      console.warn(`[review] 项目 ${projectId} 审计未写入：${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
