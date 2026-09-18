import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { ReviewCommentEntity, ReviewEntity } from '@kb/db';
import type { UserRole } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { canTransition, isTerminalTarget, transitionPatch, type TransitionTarget } from './state-machine';
import { REVIEW_TIMEOUT_REMOVER, type ReviewTimeoutRemover } from './types';
import { REVIEW_RESULT_NOTIFIER, type ReviewResultNotifier } from './review-result';

/**
 * 评审状态流转的**唯一出口**（T13 自动建评审、T14 行级评论、T15 前端都从这里走）。
 *
 * 三件事必须在这一层收口，不能下放给控制器或前端：
 * 1. **权限**：actor 的角色与身份由控制器从 `req.session.userId` 查库传入，本服务不接受任何
 *    请求体维度；非指派人且非 admin → 403。
 * 2. **状态合法性**：`canTransition`（纯函数）判状态图，非法 → 409。
 * 3. **并发**：读到的状态只用来「算补丁」，真正落地走**条件更新**（`WHERE id AND status`），
 *    `affected === 0` 即视为「该行已被他人流转」→ 409。先读后写会让两个并发请求各自成功、
 *    后写覆盖先写（TOCTOU）。
 *
 * 副作用纪律：`status` 与 `ai_state` 互不相干——本服务只写 status/decided_at/decided_by，
 * AI 侧（ai_state/ai_engine/ai_error）由 AI 初审链路自己维护。
 */
@Injectable()
export class ReviewsService {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    @Inject(REVIEW_TIMEOUT_REMOVER) private readonly removeTimeoutJob: ReviewTimeoutRemover,
    @Inject(REVIEW_RESULT_NOTIFIER) private readonly notifyResult: ReviewResultNotifier,
  ) {}

  /**
   * 流转一笔评审。附带 `comment` 时，同一事务里再写一条 `source='human'` 的整体评论
   * （无行级锚点：path/line 均为 NULL，满足 ck_review_comments_anchor）。
   */
  async transition(
    reviewId: number,
    actorId: number,
    actorRole: UserRole,
    to: TransitionTarget,
    comment?: string,
  ): Promise<ReviewEntity> {
    const decidedAt = new Date();
    const review = await this.ds.transaction(async (mgr) => {
      const repo = mgr.getRepository(ReviewEntity);
      const row = await repo.findOne({ where: { id: reviewId } });
      if (!row) throw new HttpException('评审不存在', HttpStatus.NOT_FOUND);
      // 权限先于状态：非指派人看到的一律是「不给你操作」，不泄露该评审当前处于什么状态
      if (actorRole !== 'admin' && !row.assigneeIds.includes(actorId)) {
        throw new HttpException('仅被指派评审人可操作', HttpStatus.FORBIDDEN);
      }
      if (!canTransition(row.status, to)) {
        throw new HttpException('状态不允许该流转', HttpStatus.CONFLICT);
      }

      // 条件更新：把读到的 status 写进 WHERE，谁先提交谁生效，后者 affected=0。
      // 用 repository 的 affected 而不是裸 query()：裸 query 对 UPDATE 一律回 [rows, rowCount]
      // 二元组（与有无 RETURNING 无关），`!r[0]` 恒为 false（空数组也为真）、按 .length 判更是恒真。
      const updated = await repo.update(
        { id: reviewId, status: row.status },
        transitionPatch(row.status, to, actorId, decidedAt),
      );
      if (!updated.affected) {
        throw new HttpException('状态不允许该流转', HttpStatus.CONFLICT);
      }

      const body = comment?.trim();
      if (body) {
        await mgr.getRepository(ReviewCommentEntity).insert({
          reviewId, body, authorId: actorId, source: 'human',
        });
      }

      // 回读一次再返回：响应体是 DB 的真实终态（也保证形状是 camelCase 的实体而非裸行）
      const after = await repo.findOne({ where: { id: reviewId } });
      return after as ReviewEntity;
    });

    // 到达终态即撤销超时提醒（T13 绑定真实队列；本任务默认 no-op）。
    // 放在事务提交之后：这是外部副作用，不该占着行锁；失败也不能回滚已经成立的评审结论
    // （否则调用方收到 5xx 却已落库，重试还会撞 409），只告警。
    if (isTerminalTarget(to)) {
      await this.removeTimeout(review);
      await this.publishResult(review);
    }
    return review;
  }

  private async removeTimeout(review: ReviewEntity): Promise<void> {
    try {
      await this.removeTimeoutJob(review);
    } catch (e) {
      console.warn(`[reviews] 移除 review-timeout 失败（评审 ${review.id}）：${(e as Error).message}`);
    }
  }

  /**
   * 结果回流：把「通知提交人」这件事投给 worker（`NotifyJobData.direct`）。
   *
   * 与移除超时任务同款地放在事务之后、失败只告警：站内信/渠道都是外部副作用，不该占用行锁，
   * 更不该因为通知没发出去就把一次已经成立的评审结论回滚掉。
   */
  private async publishResult(review: ReviewEntity): Promise<void> {
    try {
      await this.notifyResult(review);
    } catch (e) {
      console.warn(`[reviews] 评审结果回流失败（评审 ${review.id}）：${(e as Error).message}`);
    }
  }
}
