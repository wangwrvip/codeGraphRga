import { Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { clampInt } from '../search/clamp';
import { ProjectAccessGuard } from '../projects/access.guard';
import type { SessionUser } from '../auth/sessions.guard';
import { HistoryService } from './history.service';

/** 登录可读；diff/compare 见 Task 7。评审相关读面带 viewer（review-delegation：转派评审仅参与人可见）。 */
@Controller('projects')
@UseGuards(ProjectAccessGuard)
export class HistoryController {
  constructor(private readonly history: HistoryService) {}

  /** path（可选，项目相对）：单文件历史模式只回该文件的差异——落库/入队仍是整修订 */
  @Get(':id/commits/:rev/diff')
  commitDiff(@Param('id', ParseIntPipe) id: number, @Param('rev', ParseIntPipe) rev: number, @Query('path') path?: string) {
    return this.history.commitDiff(id, rev, path?.trim() || undefined);
  }

  @Get(':id/compare')
  compare(
    @Param('id', ParseIntPipe) id: number,
    @Query('from', ParseIntPipe) from: number,
    @Query('to', ParseIntPipe) to: number,
    @Query('path') path?: string,
  ) {
    return this.history.compare(id, from, to, path?.trim() || undefined);
  }

  /**
   * 历史页「加入评审」：手动把该 revision 挂进评审任务列表。已加入（评审已存在）→
   * 200 { reviewId, existed:true }；已提交创建中 → 202 { queued:true }（service 层判定）。
   * 登录可写（与评审流转同口径：不加 @Roles——评审是团队协作面，不是管理员专属操作）。
   * 转派过的评审对非参与人不可见：非参与人拿到的是 202，不是评审 id（service 层判定）。
   */
  @Post(':id/commits/:rev/review')
  @HttpCode(HttpStatus.OK)
  requestReview(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Param('rev', ParseIntPipe) rev: number) {
    return this.history.requestReview(id, rev, req.user as SessionUser);
  }

  @Get(':id/commits')
  commits(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Query('author') author?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('q') q?: string,
    @Query('path') path?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.history.commits(id, {
      author: author?.trim() || undefined,
      from: from?.trim() || undefined,
      to: to?.trim() || undefined,
      q: q?.trim() || undefined,
      path: path?.trim() || undefined,
      page: clampInt(page, 1, 1, 1_000_000),
      pageSize: clampInt(pageSize, 50, 1, 100),
    }, req.user as SessionUser);
  }
}
