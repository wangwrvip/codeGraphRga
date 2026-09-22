import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { clampInt } from '../search/clamp';
import { HistoryService } from './history.service';

/** 登录可读；diff/compare 见 Task 7 */
@Controller('projects')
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

  @Get(':id/commits')
  commits(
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
    });
  }
}
