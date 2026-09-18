import { Body, Controller, Get, Param, ParseIntPipe, Put } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { ReviewRoutesService, type RouteInput } from './review-routes.service';

/** PUT body：整体替换的规则数组（逐字段校验在服务层，错误一律中文） */
interface ReplaceRoutesDto {
  routes?: unknown;
}

/**
 * 项目级评审人路由规则。挂 `admin/projects`，全类 `@Roles('admin')`——
 * 路由决定「谁能看到并操作一笔评审」，属于权限配置而非业务数据，只对管理员开放
 * （未登录 401 由全局 SessionsGuard 兜）。
 */
@Controller('admin/projects')
@Roles('admin')
export class ReviewRoutesController {
  constructor(private readonly routes: ReviewRoutesService) {}

  @Get(':id/review-routes')
  list(@Param('id', ParseIntPipe) id: number): Promise<RouteInput[]> {
    return this.routes.list(id);
  }

  /** 整体替换：请求体里的 `routes` 就是该项目替换后的全部规则（空数组 = 清空） */
  @Put(':id/review-routes')
  replace(@Param('id', ParseIntPipe) id: number, @Body() dto: ReplaceRoutesDto): Promise<RouteInput[]> {
    return this.routes.replace(id, dto?.routes);
  }
}
