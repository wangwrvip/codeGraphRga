import { Body, Controller, Get, Param, ParseIntPipe, Put } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { AccessService, type AccessView } from './access.service';

/** PUT body：整体替换的名单（校验在服务层，错误一律中文） */
interface PutAccessDto {
  userIds?: unknown;
}

/**
 * 项目可访问用户名单管理（design §5.1）。挂 admin/projects + 全类 @Roles('admin')
 * （review-routes 同款挂法；未登录 401 由全局 SessionsGuard 兜）。
 * PUT 是整体替换：body.userIds 就是该项目替换后的全部名单（空数组 = 清空 → 收紧为仅 admin）。
 */
@Controller('admin/projects')
@Roles('admin')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Get(':id/access')
  list(@Param('id', ParseIntPipe) id: number): Promise<AccessView> {
    return this.access.list(id);
  }

  @Put(':id/access')
  replace(@Param('id', ParseIntPipe) id: number, @Body() dto: PutAccessDto): Promise<AccessView> {
    return this.access.replace(id, dto?.userIds);
  }
}
