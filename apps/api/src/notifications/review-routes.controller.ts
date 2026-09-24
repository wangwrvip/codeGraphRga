import { Body, Controller, Get, Param, ParseIntPipe, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { ProjectAccessGuard } from '../projects/access.guard';
import { ReviewRoutesService, type RouteInput } from './review-routes.service';

/** PUT body：整体替换的规则数组（逐字段校验在服务层，错误一律中文） */
interface ReplaceRoutesDto {
  routes?: unknown;
}

/**
 * 项目级评审人路由规则。挂 `admin/projects`，类级 `@Roles('admin')` 是**兜底**
 * （其余未来方法默认 admin）；`list`/`replace` 已对名单内项目管理员开放
 * （方法级 `@Roles('admin','user')` + `ProjectAccessGuard`，名单外 404 同形「项目不存在」，
 * 未登录 401 由全局 SessionsGuard 兜）。
 */
@Controller('admin/projects')
@Roles('admin')
export class ReviewRoutesController {
  constructor(private readonly routes: ReviewRoutesService) {}

  @Get(':id/review-routes')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  list(@Param('id', ParseIntPipe) id: number): Promise<RouteInput[]> {
    return this.routes.list(id);
  }

  /** 整体替换：请求体里的 `routes` 就是该项目替换后的全部规则（空数组 = 清空） */
  @Put(':id/review-routes')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  replace(@Param('id', ParseIntPipe) id: number, @Body() dto: ReplaceRoutesDto, @Req() req: Request): Promise<RouteInput[]> {
    return this.routes.replace(id, dto?.routes, req.user as SessionUser);
  }
}
