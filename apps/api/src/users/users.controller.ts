import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { UsersService, type UserAdminItem } from './users.service';

/**
 * 管理端用户管理。挂 `admin/`，全类 `@Roles('admin')`（未登录 401 由全局 SessionsGuard 兜）。
 * 安全面：所有出口形状均为 UserAdminItem——显式列，永不回 password_hash。
 */
@Controller('admin/users')
@Roles('admin')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** GET /admin/users?q=<关键词>：模糊检索（email/disabled 扩展见 list） */
  @Get()
  list(@Query('q') q?: string): Promise<UserAdminItem[]> {
    return this.users.list(q);
  }

  /** POST /admin/users：创建账号（校验/事务/审计在 service，design §4.1） */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: unknown): Promise<UserAdminItem> {
    return this.users.create(dto);
  }

  /** PATCH /admin/users/:id：password/email/disabled 部分更新（design §4.2；停用自身在 service 拦 400） */
  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: unknown, @Req() req: Request): Promise<UserAdminItem> {
    return this.users.update(id, dto, req.user as SessionUser);
  }
}
