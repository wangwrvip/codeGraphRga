import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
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
  list(@Query('q') q?: string) {
    return this.users.list(q);
  }

  /** POST /admin/users：创建账号（校验/事务/审计在 service，design §4.1） */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: unknown): Promise<UserAdminItem> {
    return this.users.create(dto);
  }
}
