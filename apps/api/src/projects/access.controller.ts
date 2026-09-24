import { Body, Controller, Get, Param, ParseIntPipe, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { UsersService, type UserPickerItem } from '../users/users.service';
import { ProjectAccessGuard } from './access.guard';
import { AccessService, type AccessView } from './access.service';

/** PUT body：整体替换的名单（校验在服务层，错误一律中文） */
interface PutAccessDto {
  userIds?: unknown;
}

/**
 * 项目可访问用户名单管理（design §5.1）。挂 admin/projects；类级 @Roles('admin') 兜底，
 * GET/PUT 方法级开放给项目管理员（project-admin-delegation design §2：名单内用户可自管名单，
 * 方法级 @Roles('admin','user') + ProjectAccessGuard，名单外 404 同形）。
 * PUT 是整体替换：body.userIds 就是该项目替换后的全部名单（空数组 = 清空 → 收紧为仅 admin）。
 */
@Controller('admin/projects')
@Roles('admin')
export class AccessController {
  constructor(
    private readonly access: AccessService,
    private readonly users: UsersService,
  ) {}

  @Get(':id/access')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  list(@Param('id', ParseIntPipe) id: number): Promise<AccessView> {
    return this.access.list(id);
  }

  @Put(':id/access')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  replace(@Param('id', ParseIntPipe) id: number, @Body() dto: PutAccessDto, @Req() req: Request): Promise<AccessView> {
    return this.access.replace(id, dto?.userIds, req.user as SessionUser);
  }

  /** 受限选人（design §4）：字段收敛的选人面（只回 id/username），admin 与项目管理员共用；
   *  守卫同名单面（名单外 404 同形）。既有 /admin/users?q= 保留给其它 admin 消费方。 */
  @Get(':id/access/users')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  listUsers(@Param('id', ParseIntPipe) id: number, @Query('q') q?: string): Promise<UserPickerItem[]> {
    return this.users.listForPicker(q);
  }
}
