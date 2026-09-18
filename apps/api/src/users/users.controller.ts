import { Controller, Get, Query } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { UsersService, type UserBrief } from './users.service';

/**
 * 管理端用户检索。挂 `admin/`，全类 `@Roles('admin')`——用户清单只对管理员开放
 * （未登录 401 由全局 SessionsGuard 兜）。
 */
@Controller('admin/users')
@Roles('admin')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** GET /admin/users?q=<关键词>：只回 {id, username, role}（无 password_hash） */
  @Get()
  list(@Query('q') q?: string): Promise<UserBrief[]> {
    return this.users.list(q);
  }
}
