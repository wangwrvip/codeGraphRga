import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Transform } from 'class-transformer';
import type { ReviewEntity } from '@kb/db';
import { AI_ENGINES, type AiEngine } from '@kb/shared';
import { TRANSITION_TARGETS, type TransitionTarget } from './state-machine';

/**
 * `POST /reviews/:id/ai-review`（重新初审）的请求体：只声明引擎一个字段。
 * 引擎词表来自 `@kb/shared` 的 `AI_ENGINES`——平台认得的引擎只在那一份清单上，
 * 这里再写一份字符串字面量必然漂移。
 */
export class RerunAiReviewDto {
  @IsIn(AI_ENGINES as unknown as string[], { message: 'engine 必须是 llm-rag/claude-headless 之一' })
  engine!: AiEngine;
}

/**
 * `POST /reviews/:id/transition` 的请求体。
 *
 * **只声明这两个字段**：actor（是谁、什么角色）不在这里——它只由控制器从 `req.session.userId`
 * 查库得到。请求体里塞 `role` / `userId` 不构成任何表达能力（全局 ValidationPipe 的 whitelist
 * 会先把未声明字段剥掉，声明之外的字段也没有任何代码去读）。
 */
export class TransitionReviewDto {
  @IsIn(TRANSITION_TARGETS, { message: 'to 必须是 approved/rejected 之一' })
  to!: TransitionTarget;

  /** 整体评论（可选）：与本次流转同事务写入，不带行级锚点 */
  @IsOptional()
  @IsString()
  @MaxLength(4000, { message: 'comment 过长（上限 4000 字符）' })
  comment?: string;
}

/**
 * `POST /reviews/:id/comments` 的请求体（**人工**评论）。
 *
 * **只声明评论内容三件套**：作者不在这里——它只由控制器从 `req.session.userId` 取。
 * `source` / `engine` 同样不声明（它们只由 `addAi` 那条内部写入面设置），所以请求体里塞
 * `authorId` / `source: 'ai'` / `engine` 不构成任何表达能力（全局 ValidationPipe 的 whitelist
 * 会先把未声明字段剥掉，声明之外的字段也没有任何代码去读）。
 *
 * 锚点仍以**可选**声明（缺省即整体评论），「同空或同非空」由服务层判定：
 * 那里才能给出中文 400，也才与 DB 的 `ck_review_comments_anchor` 一一对应。
 */
export class CreateReviewCommentDto {
  /** 行级锚点的文件路径（项目相对路径）；与 line 必须同时给出或同时省略 */
  @IsOptional()
  @IsString()
  @MaxLength(512, { message: 'path 过长（上限 512 字符）' })
  path?: string;

  /** 行级锚点的行号；与 path 必须同时给出或同时省略 */
  @IsOptional()
  @IsInt({ message: 'line 必须是整数' })
  @Min(1, { message: 'line 必须是正整数' })
  line?: number;

  @IsString()
  @MaxLength(4000, { message: 'body 过长（上限 4000 字符）' })
  body!: string;
}

/**
 * `PATCH /reviews/:id/comments/:commentId` 的请求体（**编辑**自己的人工评论）。
 *
 * 只声明 `body`：锚点（path/line）是评论的位置身份，编辑不改变位置；作者由控制器从
 * session 取，请求体里没有身份字段的读处。
 */
export class UpdateReviewCommentDto {
  @IsString()
  @MaxLength(4000, { message: 'body 过长（上限 4000 字符）' })
  body!: string;
}

/**
 * `POST /reviews/:id/delegate`（评审转派）的请求体：只声明目标用户一个字段。
 *
 * 转派人（是谁）不在这里——它只由控制器从 `req.session.userId` 取；请求体里塞 `fromUserId` /
 * `role` 不构成任何表达能力（全局 ValidationPipe 的 whitelist 会先剥掉未声明字段）。
 * 目标用户的合法性（存在 / 未停用 / 非 customizer / 有项目权限 / 不是自己 / 不在名单）在服务层判定。
 */
export class DelegateReviewDto {
  @IsInt({ message: 'userId 必须是整数' })
  @Min(1, { message: 'userId 必须是正整数' })
  userId!: number;
}

/** `GET /reviews/:id/delegation-candidates?q=` 的查询串：按用户名子串检索（可省略 = 前 N 个候选） */
export class DelegationCandidatesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: 'q 过长（上限 64 字符）' })
  q?: string;
}

/**
 * `GET /reviews` 的查询串（**同类请求体 DTO**，与上面两个写入口的 DTO 同族，故同文件）。
 *
 * 查询串的值一律是字符串，所以三个数值/布尔字段都要显式转型：全局 `ValidationPipe` 开了
 * `transform: true` 但**没有** `enableImplicitConversion`，`'1'` 不会被隐式当成数字
 * （不转型的话 `@IsInt` 直接判假 → 400，正确用法反而被拒）。
 *
 * `mine` 的口径：只有 `'true'` / `'1'` 算真，其余（含缺省）都是假。**用户 id 不在查询串里**——
 * 它只由控制器从 `req.session.userId` 取，接口上不存在「查别人的待办」的表达能力。
 */
export class ListReviewsQueryDto {
  @IsOptional()
  @Transform(({ value }) => (value === undefined || value === null || value === '' ? undefined : Number(value)))
  @IsInt({ message: 'projectId 必须是整数' })
  @Min(1, { message: 'projectId 必须是正整数' })
  projectId?: number;

  /** 状态精确过滤；不校验枚举（未知状态会得到空列表，而不是 400——过滤条件写错不该是错误） */
  @IsOptional()
  @IsString()
  @MaxLength(16, { message: 'status 过长（上限 16 字符）' })
  status?: string;

  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === '1' || value === true)
  mine?: boolean;

  @IsOptional()
  @Transform(({ value }) => (value === undefined || value === null || value === '' ? undefined : Number(value)))
  @IsInt({ message: 'page 必须是整数' })
  @Min(1, { message: 'page 必须是正整数' })
  page?: number;

  @IsOptional()
  @Transform(({ value }) => (value === undefined || value === null || value === '' ? undefined : Number(value)))
  @IsInt({ message: 'pageSize 必须是整数' })
  @Min(1, { message: 'pageSize 必须是正整数' })
  @Max(200, { message: 'pageSize 上限 200' })
  pageSize?: number;
}

export const DEFAULT_REVIEW_PAGE_SIZE = 20;
export const MAX_REVIEW_PAGE_SIZE = 200;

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
