import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { DataSource, EntityManager } from 'typeorm';
import { ReviewEntity } from '@kb/db';
import { logWarn, type NotifyJobData, type ReviewStatus, type UserRole } from '@kb/shared';
import { canAccess } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { isDecided } from './state-machine';

/** 转派候选的一行（与受限选人 `UserPickerItem` 同形：只有 id/username，不泄露 email/role/disabled） */
export interface DelegationCandidateView { id: number; username: string }

/** 转派成立后要告诉被转派人的最小事实集（通知器只依赖这些，不依赖实体形状） */
export interface DelegationNotice {
  reviewId: number;
  projectId: number;
  revision: number;
  projectName: string;
  fromUserId: number;
  toUserId: number;
}

/** 注入契约：转派提交后把「指派评审」通知投给被转派人（失败只告警，不得回滚已成立的转派） */
export type ReviewDelegationNotifier = (notice: DelegationNotice) => void | Promise<void>;

/** 注入令牌：ReviewsModule 用真实实现（持 QUEUE_NOTIFY 的 Queue）绑定 */
export const REVIEW_DELEGATION_NOTIFIER = 'REVIEW_DELEGATION_NOTIFIER';

/** 默认实现：没有队列时通知静默跳过（与 REVIEW_RESULT_NOTIFIER 的默认值同款） */
export const NOOP_DELEGATION_NOTIFIER: ReviewDelegationNotifier = () => undefined;

/** 候选上限：选人器是渐进搜索，不需要一次拉全表 */
const CANDIDATE_LIMIT = 50;

/**
 * 评审转派的**唯一写入口**（review-delegation）。
 *
 * 语义是「替换自己」：从 `assignee_ids` 移除发起人、加入被转派人；发起人失去表决权但作为
 * 转派人保留可见性（可见性判定见 review-visibility.ts）。不碰 `status` / `ai_state` /
 * `default_reviewer_ids`，不重置评审时限——建评审时预排的提醒/升级任务原样沿用。
 *
 * 与 `ReviewsService.transition` 同款纪律：
 * 1. **权限**：actor 只由控制器从 `req.session.userId` 传入；收敛为「仅当前评审人」→ 403
 *    （admin 不因角色获得转派权，与非评审人同文案，不泄露角色差异）。
 * 2. **固定次序**（事务内行锁读之后）：404 → 终态 409 → 非指派 403（含并发转派后已不在名单）
 *    → 已表态 409 → 目标非法 400。排查时看到的第一个原因就是真正的拦阻点。
 * 3. **记录写独立表** `review_delegations`，绝不写项目可见的 `sync_events` 时间线。
 */
@Injectable()
export class ReviewDelegationService {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    @Inject(REVIEW_DELEGATION_NOTIFIER) private readonly notify: ReviewDelegationNotifier,
  ) {}

  /**
   * 转派候选：可访问该评审所属项目的用户（`project_user_access` 命中或 admin），
   * 过滤停用用户、`customizer`、自己与当前名单内用户；按用户名模糊检索（ILIKE，与受限选人同范式）。
   * 评审不存在 404；终态 409（对任何人都只报「状态不允许」，与 transition 同口径）；非当前评审人 403。
   */
  async candidates(reviewId: number, actorId: number, q?: string): Promise<DelegationCandidateView[]> {
    const rows = (await this.ds.query(
      `SELECT project_id, assignee_ids, status FROM reviews WHERE id = $1`,
      [reviewId],
    )) as Array<{ project_id: number; assignee_ids: number[] | null; status: ReviewStatus }>;
    const review = rows[0];
    if (!review) throw new HttpException('评审不存在', HttpStatus.NOT_FOUND);
    if (isDecided(review.status)) throw new HttpException('状态不允许该流转', HttpStatus.CONFLICT);
    const assigneeIds = review.assignee_ids ?? [];
    if (!assigneeIds.includes(actorId)) throw new HttpException('仅被指派评审人可操作', HttpStatus.FORBIDDEN);

    const keyword = typeof q === 'string' ? q.trim() : '';
    return (await this.ds.query(
      `SELECT u.id, u.username FROM users u
        WHERE u.disabled = false                              -- D7：停用用户不进选人器
          AND u.role <> 'customizer'                          -- 沿用项目白名单口径：录入员不可作目标
          AND u.id <> $1                                      -- 自己
          AND NOT (u.id = ANY($2::int[]))                     -- 已在当前名单
          AND ($3 = '' OR u.username ILIKE '%' || $3 || '%')
          AND (u.role = 'admin' OR EXISTS (
                SELECT 1 FROM project_user_access p WHERE p.project_id = $4 AND p.user_id = u.id))
        ORDER BY u.id
        LIMIT ${CANDIDATE_LIMIT}`,
      [actorId, assigneeIds, keyword, review.project_id],
    )) as DelegationCandidateView[];
  }

  /**
   * 把 `actorId` 在评审名单里的位置替换成 `targetId`，并落一条转派记录。
   * 返回提交后的评审实体；通知在事务提交之后投递（外部副作用不占行锁，失败只告警）。
   */
  async delegate(reviewId: number, actorId: number, targetId: number): Promise<ReviewEntity> {
    const review = await this.ds.transaction(async (mgr) => {
      // 行锁读：并发转派 / 转派与表态在同一条评审上串行化（与 transition 同一把锁）
      const row = await mgr.findOne(ReviewEntity, {
        where: { id: reviewId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new HttpException('评审不存在', HttpStatus.NOT_FOUND);
      // 终态先于 assignee 校验：对已定稿的评审，任何人都只看到「状态不允许」
      if (isDecided(row.status)) throw new HttpException('状态不允许该流转', HttpStatus.CONFLICT);
      const assigneeIds: number[] = row.assigneeIds ?? [];
      // 含并发转派后的情形：前一个事务已把 actor 换出名单，这里重新校验即 403
      if (!assigneeIds.includes(actorId)) throw new HttpException('仅被指派评审人可操作', HttpStatus.FORBIDDEN);
      // 已表态的评审人不能转派：避免已表达的结论被转派绕过（D6）
      const voted = (await mgr.query(
        `SELECT 1 FROM review_verdicts WHERE review_id = $1 AND user_id = $2`,
        [reviewId, actorId],
      )) as unknown[];
      if (voted.length > 0) throw new HttpException('已表态过，不可转派', HttpStatus.CONFLICT);
      await this.assertTarget(mgr, row.projectId, assigneeIds, actorId, targetId);

      // 原位替换：多评审人评审中其他评审人的位置与表决权不变（[A,B] → [C,B]）
      const next = assigneeIds.map((id) => (id === actorId ? targetId : id));
      await mgr.update(ReviewEntity, { id: reviewId }, { assigneeIds: next });
      await mgr.query(
        `INSERT INTO review_delegations (review_id, from_user_id, to_user_id) VALUES ($1, $2, $3)`,
        [reviewId, actorId, targetId],
      );
      return (await mgr.findOne(ReviewEntity, { where: { id: reviewId } })) as ReviewEntity;
    });
    await this.notifyDelegated(review, actorId, targetId);
    return review;
  }

  /**
   * 转派目标的合法性（全部 400，名单不变）：不是自己、不在当前名单、真实存在、未停用、
   * 非 `customizer`、可访问该项目（`canAccess`：admin 短路或 `project_user_access` 命中——
   * 与项目白名单同一判定源）。
   */
  private async assertTarget(
    mgr: EntityManager,
    projectId: number,
    assigneeIds: number[],
    actorId: number,
    targetId: number,
  ): Promise<void> {
    const bad = (message: string): never => {
      throw new HttpException(message, HttpStatus.BAD_REQUEST);
    };
    if (targetId === actorId) bad('不能转派给自己');
    if (assigneeIds.includes(targetId)) bad('该用户已是当前评审人');
    const users = (await mgr.query(
      `SELECT id, role, disabled FROM users WHERE id = $1`,
      [targetId],
    )) as Array<{ id: number; role: UserRole; disabled: boolean }>;
    const target = users[0];
    if (!target) bad('目标用户不存在');
    if (target.disabled) bad('目标用户已停用');
    if (target.role === 'customizer') bad('该用户不可作为转派目标');
    if (!(await canAccess(this.ds, { id: target.id, role: target.role }, projectId))) {
      bad('目标用户无该项目访问权限');
    }
  }

  /** 通知在提交后、失败只告警：站内信/渠道是外部副作用，不该把一次已经成立的转派回滚掉 */
  private async notifyDelegated(review: ReviewEntity, fromUserId: number, toUserId: number): Promise<void> {
    try {
      const project = (await this.ds.query(`SELECT name FROM projects WHERE id = $1`, [review.projectId])) as Array<{ name: string }>;
      if (!project[0]) return;
      await this.notify({
        reviewId: review.id,
        projectId: review.projectId,
        revision: review.revision,
        projectName: project[0].name,
        fromUserId,
        toUserId,
      });
    } catch (e) {
      logWarn('reviews', `转派通知失败（评审 ${review.id} → 用户 ${toUserId}）：${(e as Error).message}`);
    }
  }
}

/**
 * 真实实现：把「指派评审」通知以 `NotifyJobData.direct` 投进 `QUEUE_NOTIFY`，由 worker 的
 * `notifyUsers` 收口站内信写入与渠道推送（与建评审时的 notifyAssignees 同一条投递形态；
 * api 侧不建渠道实现、不碰密文，理由见 review-result.ts 文件头）。
 * **不设自定义 jobId**：能走到这里的只有「行锁内赢家的那一次转派」，无需去重。
 */
export function createReviewDelegationNotifier(queue: Queue<NotifyJobData>): ReviewDelegationNotifier {
  return async (n) => {
    await queue.add(
      'notify',
      {
        projectId: n.projectId,
        revisions: [n.revision],
        batchId: `review-delegate:${n.reviewId}:${n.toUserId}`,
        direct: {
          userIds: [n.toUserId],
          title: `指派评审：${n.projectName} r${n.revision}`,
          body: `项目「${n.projectName}」的提交 r${n.revision} 已转派给你评审，请在评审页确认。`,
          link: `/reviews/${n.reviewId}`,
          level: 'info',
        },
      },
      { removeOnComplete: true },
    );
  };
}
