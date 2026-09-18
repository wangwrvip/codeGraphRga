import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { ReviewEntity } from '@kb/db';
import { TRANSITION_TARGETS, type TransitionTarget } from './state-machine';

/**
 * `POST /reviews/:id/transition` 的请求体。
 *
 * **只声明这两个字段**：actor（是谁、什么角色）不在这里——它只由控制器从 `req.session.userId`
 * 查库得到。请求体里塞 `role` / `userId` 不构成任何表达能力（全局 ValidationPipe 的 whitelist
 * 会先把未声明字段剥掉，声明之外的字段也没有任何代码去读）。
 */
export class TransitionReviewDto {
  @IsIn(TRANSITION_TARGETS, { message: 'to 必须是 reviewing/approved/rejected 之一' })
  to!: TransitionTarget;

  /** 整体评论（可选）：与本次流转同事务写入，不带行级锚点 */
  @IsOptional()
  @IsString()
  @MaxLength(4000, { message: 'comment 过长（上限 4000 字符）' })
  comment?: string;
}

/**
 * 评审到达终态后移除 review-timeout 延迟任务的注入点。
 *
 * 本任务只提供这个 hook（默认 no-op）：队列语义（投递/取消/升级）是 T13 的职责，
 * 这里不引入队列抽象，只留一个「谁在什么时候被调用」的契约。
 */
export type ReviewTimeoutRemover = (review: ReviewEntity) => void | Promise<void>;

/** 注入令牌：T13 在 ReviewsModule 里用真实实现（持 BullMQ queue）替换默认值 */
export const REVIEW_TIMEOUT_REMOVER = 'REVIEW_TIMEOUT_REMOVER';

/** 默认实现：本任务还没有队列，终态后无事可做 */
export const NOOP_TIMEOUT_REMOVER: ReviewTimeoutRemover = () => undefined;
