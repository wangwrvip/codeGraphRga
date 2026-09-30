import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import type { SvnClient } from '@kb/svn-client';
import {
  REVIEW_STATUS,
  loadPlatformConfig,
  logInfo,
  logWarn,
  reviewTimeoutJobId,
  toProjectRelativePath,
  type AiEngine,
  type AiReviewJobData,
  type CredentialCipher,
  type PlatformConfig,
  type ReviewTimeoutJobData,
  type ReviewStatus,
} from '@kb/shared';
import type { NotifyProcessor } from '../notify/notify.processor';
import { writeAudit } from '../sync/audit';
import { countReviewFiles, storeReviewFilesSafe } from './review-files.store';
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
  /** 变更文件落库面：worker 是唯一能连 svn 拉 diff 的进程（api 容器对弱证书 SVN 必败） */
  svn: SvnClient;
  /** 项目凭据解密（落 diff 也要带 auth）；匿名项目 cipher 用不上，可为 null */
  cipher: CredentialCipher | null;
}

export interface ReviewRunResult {
  /** 本批**新建**的评审 id */
  created: number[];
  /** 本批撞上 (project_id, revision) 唯一约束、已存在的评审 id（不重复建、不重复通知） */
  existing: number[];
  /** 项目未开启自动评审 → 整批跳过（`created`/`existing` 都为空） */
  skipped: boolean;
}

/** 补偿分支读的评审现状（见 `reconcileEffects`） */
interface ReviewState {
  status: ReviewStatus;
  /** 当前指派（重新读取，不用建评审时的快照） */
  assignees: number[];
  /** 已经收到过指派通知的人（按通知表反查；补偿据此只补「还没发到的」那部分） */
  notified: Set<number>;
}

/**
 * 评审终态：补偿分支不给这些状态补指派通知（结果通知已由状态机发过）。
 * 取自 `@kb/shared` 的 `REVIEW_STATUS`（数组末尾两个即终态），不另写一份字符串字面量——
 * 状态集合将来扩了，这里跟着走，不会静默漏掉一个新终态。
 */
const TERMINAL_STATUSES: ReadonlySet<ReviewStatus> = new Set(REVIEW_STATUS.slice(2));

/** projects 行投影：本处理器真正读到的列 */
interface ProjectRow {
  id: number;
  name: string;
  /** svn 项目 URL：把 changed_files 的仓库根相对路径剥成项目相对（见 changedFiles） */
  svn_url: string;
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
  private readonly svn: SvnClient;
  private readonly cipher: CredentialCipher | null;
  private readonly cfg: PlatformConfig;

  constructor(deps: ReviewDeps) {
    this.ds = deps.ds;
    this.notify = deps.notify;
    this.timeoutQueue = deps.timeoutQueue;
    this.aiQueue = deps.aiQueue;
    this.svn = deps.svn;
    this.cipher = deps.cipher;
    // 与 ImpactProcessor/NotifyProcessor 同款：配置在构造期读一次（进程级不变）
    this.cfg = loadPlatformConfig(process.cwd());
  }

  /**
   * 处理一批 revision。项目不存在 → 整批跳过（reviews 的外键会拒绝写入）。
   *
   * `opts.manual`（历史页「加入评审」投的手动批次）：跳过 `auto_review` 开关闸——
   * auto_review 管「提交来了要不要**自动**建评审」，手动加入是用户的明确意志；
   * 其余流程（路由指派 / 变更文件落库 / 超时提醒 / 指派通知 / AI 初审）与自动批次同一条路。
   */
  async runBatch(
    projectId: number,
    revisions: number[],
    batchId: string,
    opts: { manual?: boolean } = {},
  ): Promise<ReviewRunResult> {
    const startedAt = Date.now();
    const project = await this.project(projectId);
    if (!project) {
      logWarn('review', `项目 ${projectId} 不存在，跳过批次 ${batchId}`);
      return { created: [], existing: [], skipped: true };
    }
    if (!project.auto_review && !opts.manual) {
      logInfo('review', `评审批次跳过：项目 ${projectId}（${project.name}）未开启自动评审（batchId=${batchId}）`);
      await this.audit(projectId, { reason: 'auto_review_disabled', batchId });
      return { created: [], existing: [], skipped: true };
    }
    logInfo(
      'review',
      `评审批次开始：项目 ${projectId}（${project.name}），${revisions.length} 个 revision` +
        `（batchId=${batchId}${opts.manual ? '，手动加入' : ''}）`,
    );

    const routes = await this.routes(projectId);
    const created: number[] = [];
    const existing: number[] = [];

    for (const revision of revisions) {
      const files = await this.changedFiles(project, revision);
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
        if (rows[0]) {
          existing.push(rows[0].id);
          await this.reconcileEffects(project, rows[0].id, revision);
          await this.ensureFiles(project, rows[0].id, revision);
        }
        continue;
      }

      created.push(id);
      // 变更文件落库在排 AI 之前：AI 初审的 diff 取数是 cached-first，直接读这批行
      await this.storeFiles(project, id, revision);
      await this.scheduleTimeouts(project, id);
      await this.notifyAssignees(project, id, revision, assignees);
      await this.enqueueAi(project, id);
    }

    logInfo(
      'review',
      `评审批次完成：项目 ${projectId} 新建 ${created.length} 条（${created.join(',')}）` +
        `、已存在 ${existing.length} 条（${existing.join(',')}），耗时 ${Date.now() - startedAt}ms`,
    );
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
    if (!project.ai_review_enabled) return;
    if (!this.aiQueue) {
      // 项目开了 AI 但队列没装配（配置不完整）：评审行已是 pending，静默不入队会把
      // 「初审永远不动」伪装成「初审排队中」，必须留一条线索
      logWarn('review', `评审 ${reviewId}（项目 ${project.id}）已启用 AI 初审但 ai-review 队列未装配，未入队`);
      return;
    }
    logInfo('review', `触发 AI 初审：评审 ${reviewId}（项目 ${project.id}）已入队 ${AI_REVIEW_JOB_NAME}`);
    await this.aiQueue.add(AI_REVIEW_JOB_NAME, { reviewId }, { removeOnComplete: true });
  }

  /** 新建评审后立即落库变更文件（diff 拉取→按文件存 hunks，见 review-files.store）。
   *  安全包装内部已把失败降级为审计：diff 是评审的增强面而非成立条件，拉不动 svn 时
   *  评审照建（评审页该文件显示「无文本差异/加载失败」而不是整个评审消失）。 */
  private async storeFiles(project: ProjectRow, reviewId: number, revision: number): Promise<void> {
    await storeReviewFilesSafe({ ds: this.ds, svn: this.svn, cipher: this.cipher }, project.id, reviewId, revision);
  }

  /** 重放补偿：评审已存在但一行文件都没有（当次落库失败 / 迁移前的旧评审）时补拉一次。
   *  与 reconcileEffects 同构——副作用非事务性，重放批次只补缺的那部分；已有行则不重复拉
   *  （ON CONFLICT 兜底 + 这里省一次 17MB 级 diff 拉取）。 */
  private async ensureFiles(project: ProjectRow, reviewId: number, revision: number): Promise<void> {
    if ((await countReviewFiles(this.ds, reviewId)) > 0) return;
    await storeReviewFilesSafe({ ds: this.ds, svn: this.svn, cipher: this.cipher }, project.id, reviewId, revision);
  }

  /**
   * 重试补偿：评审**已存在**时补齐三层副作用里缺的那部分。
   *
   * 为什么必须补：`QUEUE_REVIEW` 的生产端设了 `attempts: 3`（impact.processor 入队处），
   * 但三层副作用**不是事务性的**——`scheduleTimeouts` 成功而 `notifyAssignees` 抛错
   * （`notifyUsers` → `deliver` 的渠道重试耗尽后 throw）时，整个 job 失败重试；重试时评审
   * 已在，`ON CONFLICT DO NOTHING` 不再 `RETURNING` ⇒ 旧实现直接 `continue` ⇒ **三层副作用
   * 被永久跳过**：评审人永远收不到指派通知、评审永远没有超时提醒。静默失效，正是本 change
   * 反复要避免的形态。
   *
   * 为什么按 jobId 存在性补齐而不是「先写审计标记、重试时读标记」（审查者给的两种写法之一）：
   * `timeoutQueue.getJob(reviewTimeoutJobId(id, phase))` 是**有界的**（2 次查询），语义就是
   * 「这个待办还在不在」——问「还要不要再排一次」。审计标记要新增一种 detail 形状、
   * 且与 DB 行与队列状态三方对账，反而更大更难证。副作用本身都幂等：delayed job 用固定
   * jobId（重复 add 不产生第二条），指派通知由「先查通知表、缺才发」兜住。
   */
  private async reconcileEffects(project: ProjectRow, reviewId: number, revision: number): Promise<void> {
    // ① 两个 delayed job：只补缺的那个。
    //    这里**不是**因为「不能 remove」才不这么做——`remove` 对 3 段 id 是允许的：
    //    `Custom Id cannot contain :` 只存在于 `Job.create` 的自定义 jobId 校验
    //    （bullmq job.js，且恰好放行 3 段），而 `Queue.remove(jobId)` 与 `Job.remove()`
    //    都不做任何 jobId 校验（本文件同批新增的 review.int.spec 用例就在直接
    //    `timeoutQueue.remove(reviewTimeoutJobId(id,'remind'))`，反证了这条）。
    //    选 `getJob` 存在性是因为它**直接回答「待办在不在」**、语义贴合「还要不要再排一次」，
    //    且只有两次有界查询；「先 remove 再 add」则要多一次无谓的写，还得处理 remove 的返回值。
    await this.ensureTimeoutJobs(project, reviewId);

    const current = await this.reviewState(project.id, reviewId);
    if (!current) return; // 行已删（并发清理）：外键会拒绝后续写入，直接收手

    // ② 指派通知：终态评审不补（结果通知已由状态机发过，事后追加指派通知就是骚扰），
    //    非终态按**当前** assignee_ids 补（重新读取，不用可能过期的建评审时快照）
    if (!TERMINAL_STATUSES.has(current.status) && current.assignees.length > 0) {
      const pending = current.assignees.filter((userId) => !current.notified.has(userId));
      if (pending.length > 0) await this.notifyAssignees(project, reviewId, revision, pending);
    }

    // ③ AI 初审：评审行存在即建评审那次已经入过队（或按开关本就不该入队），不补排——
    //    无自定义 jobId 的 `add` 每次都是新任务，补排会把同一份 diff 烧第二遍
  }

  /** 补齐缺的 delayed job（存在的那个原样留着：重复 add 只会在 Redis 里做一次读-比-写，不会重置 delay） */
  private async ensureTimeoutJobs(project: ProjectRow, reviewId: number): Promise<void> {
    for (const phase of ['remind', 'escalate'] as const) {
      const jobId = reviewTimeoutJobId(reviewId, phase);
      if (await this.timeoutQueue.getJob(jobId)) continue;
      const timeoutHours = project.review_timeout_hours ?? this.cfg.review.defaultTimeoutHours;
      const escalateHours = project.review_escalate_hours ?? timeoutHours;
      await this.timeoutQueue.add(
        REVIEW_TIMEOUT_JOB_NAME,
        { reviewId, escalate: phase === 'escalate' },
        {
          jobId,
          delay: hoursToMs(phase === 'escalate' ? timeoutHours + escalateHours : timeoutHours),
          removeOnComplete: true,
        },
      );
    }
  }

  /** 补偿分支要读「现在的」评审状态：状态 + 当前指派 + 该评审人是否已收到过指派通知 */
  private async reviewState(projectId: number, reviewId: number): Promise<ReviewState | null> {
    const rows = (await this.ds.query(
      `SELECT r.status, r.assignee_ids, ARRAY(
                SELECT n.user_id FROM notifications n
                 WHERE n.project_id = r.project_id AND n.title = '指派评审：' || p.name || ' r' || r.revision
              ) AS notified_ids
         FROM reviews r JOIN projects p ON p.id = r.project_id
        WHERE r.id=$1`,
      [reviewId],
    )) as Array<{ status: ReviewStatus; assignee_ids: number[] | null; notified_ids: number[] | null }>;
    const row = rows[0];
    if (!row) return null;
    return {
      status: row.status,
      assignees: row.assignee_ids ?? [],
      notified: new Set((row.notified_ids ?? []).map(Number)),
    };
  }

  private async project(projectId: number): Promise<ProjectRow | null> {
    const rows = (await this.ds.query(
      `SELECT id, name, svn_url, auto_review, default_reviewer_ids, review_timeout_hours, review_escalate_hours,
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

  /**
   * 该 revision 的**项目相对**变更文件集合（路由匹配的输入）。
   *
   * 必须在这里归一：`commits.changed_files` 是同步管道从 `svn log` 原样落库的，而 svn log 给的是
   * **仓库根锚定**路径（T20 在临时仓库与真实 FGV100 的 dev 库上都实测到
   * `/trunk/NVR_APP/branches/projectMixmultiple/libStore/x.c` 形态）；`matchPath` / `matchAny`
   * 的契约、以及影响面 `impact.files[].path` 都是项目相对。不归一的话管理端按提示写的
   * `driver/**`、`libStore/**` 这类规则在生产里永不命中，而指派会静默回落到项目默认评审人
   * ——「路由配了但没用」不会有任何报错。
   *
   * ⚠ 不要以为「svn_url 已是项目目录时这里是空操作」——**恰恰相反**：FGV100 的 `svn_url`
   * **就是**项目目录（`…/branches/projectMixmultiple`），而 log 路径仍是仓库根锚定的 `/trunk/...`。
   * 能剥掉它的**只有** `toProjectRelativePath` 的第②步（按 svn_url 最后一段定位并剥除）；
   * 第①步「剥仓库根」对以 `/` 开头的 log 路径**永不生效**。删掉这次归一会让上面那条
   * 「路由静默失效」整段复发；单测已按真实形态钉住（`review.processor.spec.ts`）。
   */
  private async changedFiles(project: ProjectRow, revision: number): Promise<string[]> {
    const rows = (await this.ds.query(`SELECT changed_files FROM commits WHERE project_id=$1 AND revision=$2`, [
      project.id,
      revision,
    ])) as Array<{ changed_files: string[] | null }>;
    return (rows[0]?.changed_files ?? []).map((p) => toProjectRelativePath(project.svn_url, p));
  }

  /** 审计失败不得打断建评审（与 NotifyProcessor.audit 同款兜底） */
  private async audit(projectId: number, detail: Record<string, unknown>): Promise<void> {
    try {
      await writeAudit(this.ds, projectId, 'review', 'info', detail);
    } catch (e) {
      logWarn('review', `项目 ${projectId} 审计未写入：${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
