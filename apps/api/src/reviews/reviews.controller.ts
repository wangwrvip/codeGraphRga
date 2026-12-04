import { Body, BadRequestException, Controller, Delete, Get, HttpCode, HttpStatus, HttpException, Inject, Param, ParseIntPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { DataSource } from 'typeorm';
import type { DiffFile } from '@kb/shared';
import type { ReviewEntity } from '@kb/db';
import type { UserRole } from '@kb/shared';
import { type SessionUser } from '../auth/sessions.guard';
import { ReviewShareAccess, type ReviewShareGuest } from '../auth/review-share.decorator';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { HistoryService } from '../history/history.service';
import { ReviewsService, type ReviewsPageView } from './reviews.service';
import { ReviewCommentsService, type ReviewCommentView, type ReviewDetailView } from './review-comments.service';
import { ReviewFilesService, type ReviewFileDiffView, type ReviewFilesView } from './review-files.service';
import { assertReviewVisible as assertVisible } from './review-visibility';
import { type DelegationCandidateView, ReviewDelegationService } from './review-delegation.service';
import {
  CreateReviewCommentDto, DelegationCandidatesQueryDto, DelegateReviewDto, ListReviewsQueryDto, RerunAiReviewDto,
  TransitionReviewDto, UpdateReviewCommentDto,
} from './types';

/**
 * 评审的写入口（**登录可读，不加 `@Roles`**）：谁能流转由 ReviewsService 按
 * 「是否被指派评审人」逐笔判定（admin 无越权定稿权）——同一路由对不同评审的答案不同，
 * 不是「整类接口的准入」，所以不能用 RolesGuard 表达（未登录仍是全局 SessionsGuard 拦下的 401）。
 *
 * 越权面收口：actor 的 id 只取自 `req.session.userId`，角色由该 id 查 `users` 表得到。
 * 请求体里没有 role/userId 的读处——接口上不存在「以他人的管理员身份流转」的表达能力。
 */
@Controller('reviews')
export class ReviewsController {
  constructor(
    private readonly reviews: ReviewsService,
    private readonly comments: ReviewCommentsService,
    private readonly reviewFiles: ReviewFilesService,
    private readonly delegation: ReviewDelegationService,
    private readonly history: HistoryService,
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}

  /**
   * 评审列表（T15 列表页的数据源）。
   *
   * `mine=true` 是「待我评审」：用户 id **只**取自 `req.session.userId`，查询串里没有用户 id，
   * 所以这不是「查别人待办」的入口（与 transition/comments 同一越权面收口口径）。
   * 登录可读：本控制器不加 `@Roles`。
   */
  @Get()
  list(@Req() req: Request, @Query() query: ListReviewsQueryDto): Promise<ReviewsPageView> {
    return this.reviews.list({
      actorId: req.session.userId as number,   // 全局 SessionsGuard 已保证存在
      projectId: query.projectId,
      status: query.status,
      mine: query.mine,
      page: query.page,
      pageSize: query.pageSize,
      viewer: req.user as SessionUser,
    });
  }

  /**
   * 评审详情（评审页首屏）：评审行 + `commits.changed_files`（变更文件）+ `commits.impact`（未计算为 null）。
   * 登录可读（同 transition 口径：本控制器不加 `@Roles`）。
   */
  @Get(':id')
  @ReviewShareAccess()
  async detail(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<ReviewDetailView> {
    await this.assertReviewReadable(req, id);
    return this.comments.detail(id);
  }

  /** 评论列表（按 id 升序，含 AI 与人工混排；AI 的 authorName 为 null）。评审不存在 → 404（服务层判定） */
  @Get(':id/comments')
  @ReviewShareAccess()
  async listComments(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<ReviewCommentView[]> {
    await this.assertReviewReadable(req, id);
    return this.comments.list(id);
  }

  /**
   * 写一条**人工**评论。作者 id 只取自 `req.session.userId`：请求体里的 `authorId`/`source`/`engine`
   * 没有任何读处（ValidationPipe 的 whitelist 也会先剥掉未声明字段），接口上不存在
   * 「以他人身份评论」或「伪造 AI 评论」的表达能力。
   *
   * 回来是 201（写入了新资源；Nest 对 POST 的默认码就是 201，这里不做 `@HttpCode` 覆盖）。
   * **不触发状态流转**：评论是表达意见，流转是行使结论权，两者的权限口径不同（见服务头注释）。
   */
  @Post(':id/comments')
  async addComment(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateReviewCommentDto,
  ): Promise<ReviewCommentView> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    const authorId = req.session.userId as number;   // 全局 SessionsGuard 已保证存在
    return this.comments.addHuman(id, authorId, { path: dto.path, line: dto.line, body: dto.body });
  }

  /**
   * 编辑自己的人工评论正文（review-detail-ux）。作者只取自 session；服务层判定
   * 「评论属于该评审 / 作者是本人 / 评审未终态」，管理员也没有越权改他人意见的能力。
   */
  @Patch(':id/comments/:commentId')
  @HttpCode(HttpStatus.OK)
  async updateComment(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Param('commentId', ParseIntPipe) commentId: number,
    @Body() dto: UpdateReviewCommentDto,
  ): Promise<ReviewCommentView> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    return this.comments.updateHuman(id, commentId, req.session.userId as number, dto.body);
  }

  /** 删除自己的人工评论（硬删除）；权限与终态冻结规则同 `PATCH`。 */
  @Delete(':id/comments/:commentId')
  @HttpCode(HttpStatus.OK)
  async deleteComment(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Param('commentId', ParseIntPipe) commentId: number,
  ): Promise<{ deleted: true }> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    await this.comments.deleteHuman(id, commentId, req.session.userId as number);
    return { deleted: true };
  }

  /**
   * 该评审 revision 的 diff。复用 `HistoryService.commitDiff(projectId, revision)`（既有公开方法，
   * 不改 `apps/api/src/history/*`）：它已含 `svn diff -c rev` + `parseUnifiedDiff` + LRU + 统一 503 降级。
   *
   * 先过一层评审存在性：`GET /reviews/不存在/diff` 要 404，而不是拿一个不存在的 projectId 去查 svn
   * 得到 503——那会把「没有这条评审」误报成「svn 挂了」。
   */
  @Get(':id/diff')
  async diff(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<DiffFile[]> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    const review = await this.comments.detail(id);
    return this.history.commitDiff(review.review.projectId, review.review.revision);
  }

  /**
   * 变更文件列表（评审页可点击文件清单的数据源）：review_files 元数据 ∪ commits.changed_files。
   * 只回元数据不回 hunks——r4161 量级是 2059 文件，列表页按需再取单文件（见 file-diff）。
   * 登录可读；评审不存在 404（服务层判定）。
   */
  @Get(':id/files')
  @ReviewShareAccess()
  async files(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<ReviewFilesView> {
    await this.assertReviewReadable(req, id);
    return this.reviewFiles.files(id);
  }

  /**
   * 单文件 diff：按 path 寻址（命中 review_files 直返、不碰 svn；miss 回退实时拉取）。
   * path 是列表接口给的 `files[].path` 原值（项目相对，UNIQUE(review_id,path) 可寻址）。
   */
  @Get(':id/file-diff')
  @ReviewShareAccess()
  fileDiff(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Query('path') path?: string,
  ): Promise<ReviewFileDiffView> {
    return this.assertReviewReadable(req, id).then(() => {
      const p = path?.trim();
      if (!p) throw new BadRequestException('path 必填（取列表接口返回的 files[].path）');
      return this.reviewFiles.fileDiff(id, p);
    });
  }

  @Post(':id/transition')
  @HttpCode(HttpStatus.OK)
  async transition(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TransitionReviewDto,
  ): Promise<ReviewEntity> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    const actorId = req.session.userId as number;   // 全局 SessionsGuard 已保证存在
    return this.reviews.transition(id, actorId, dto.to, dto.comment);
  }

  /**
   * 用指定引擎重跑 AI 初审（「llm-rag / Claude 哪个评得准」的对比入口）。**admin 专用**：
   * 重跑要真金白银地调一次 LLM/claude CLI，且会替换该引擎的旧意见——这与「表达意见」的
   * 评论权限口径不同，收窄到管理员。角色仍只从 session 用户查库得来（与 transition 同源）。
   * 引擎词表由 `RerunAiReviewDto` 的 `@IsIn(AI_ENGINES)` 把关（400）。
   */
  @Post(':id/ai-review')
  @HttpCode(HttpStatus.ACCEPTED)
  async rerunAi(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RerunAiReviewDto,
  ): Promise<{ queued: true; jobId: string }> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    const role = await this.actorRoleOf(req.session.userId as number);
    if (role !== 'admin') throw new HttpException('仅管理员可重新初审', HttpStatus.FORBIDDEN);
    return this.reviews.rerunAi(id, dto.engine);
  }

  /**
   * 转派候选（评审页「转派」选人器的数据源）：可访问该项目的用户，已过滤停用 / customizer /
   * 自己 / 当前名单。登录可读，但**只有当前评审人**才拿得到（403，与转派接口同口径）——
   * 名单不是公开信息，非评审人没有必要知道「谁可以被转派」。评审不可见 404、终态 409。
   */
  @Get(':id/delegation-candidates')
  async delegationCandidates(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: DelegationCandidatesQueryDto,
  ): Promise<DelegationCandidateView[]> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    return this.delegation.candidates(id, req.session.userId as number, query.q);
  }

  /**
   * 评审转派（review-delegation）：当前评审人把自己替换成目标用户（`{ userId }`）。
   * 转派人只取自 `req.session.userId`；权限 / 状态 / 已表态 / 目标合法性全在服务层按固定次序判定
   * （404 → 终态 409 → 非评审人 403 → 已表态 409 → 目标非法 400）。成功回最新详情（名单已更新）。
   */
  @Post(':id/delegate')
  @HttpCode(HttpStatus.OK)
  async delegate(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DelegateReviewDto,
  ): Promise<ReviewDetailView> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    await this.delegation.delegate(id, req.session.userId as number, dto.userId);
    return this.comments.detail(id);
  }

  /** 角色只从 session 用户查库得来（与 RolesGuard 同源的口径），请求体里的 role 一律不读 */
  private async actorRoleOf(userId: number): Promise<UserRole> {
    const rows = (await this.ds.query('SELECT role FROM users WHERE id=$1', [userId])) as Array<{ role: UserRole }>;
    const role = rows[0]?.role;
    // session 指向一个已不存在的用户（被删号）：当作未登录，而不是降级成普通用户继续走
    if (!role) throw new HttpException('登录用户不存在', HttpStatus.UNAUTHORIZED);
    return role;
  }

  /** 评审可见性（review-visibility）：未转派评审沿用项目级可见；转派评审仅历任转派人 ∪ 当前评审人 ∪ admin。
   *  不可见 → 404「项目不存在」（与项目不可见同形）；评审行不存在时不拦——「评审不存在」的 404 语义留给既有服务层。 */
  private assertReviewVisible(reviewId: number, user: SessionUser): Promise<void> {
    return assertVisible(this.ds, user, reviewId);
  }

  /**
   * 读面准入（review-share-token）：分享访客只校验 token 绑定的评审 id（守卫已验 token，
   * 这里再兜一层，防御守卫顺序被改坏）；其余请求沿用既有可见性规则。
   * 只用于四个标了 @ReviewShareAccess 的 GET，写接口不得调用。
   */
  private async assertReviewReadable(req: Request, reviewId: number): Promise<void> {
    const guest = (req as Request & { reviewGuest?: ReviewShareGuest }).reviewGuest;
    if (guest) {
      if (guest.reviewId !== reviewId) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
      return;
    }
    await this.assertReviewVisible(reviewId, req.user as SessionUser);
  }
}
