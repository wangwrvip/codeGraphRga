import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { IS_PUBLIC_KEY } from './public.decorator';
import type { UserRole } from '@kb/shared';

/** SessionsGuard 查库后挂到 req.user 的用户行（RolesGuard 与控制器只读它，不再二次查库） */
export interface SessionUser {
  id: number;
  username: string;
  role: UserRole;
}

/**
 * 会话闸（design §3「每请求恰好一次用户查询」）：
 * - @Public 直放（不查库）；
 * - session 无 userId → 401「未登录」；
 * - 用户行缺失（被删）→ 401「登录已失效」；
 * - disabled → 401「账号已停用」——「停用后既有会话立即失效」由这里承担，不依赖任何失效广播；
 * - 通过 → req.user = {id, username, role}。
 * 查询数核算：@Roles 路由 1→1（RolesGuard 的查询挪到了这里）；非 @Roles 用户侧路由 0→1（主键查询）。
 */
@Injectable()
export class SessionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;
    const req = ctx.switchToHttp().getRequest();
    if (!req.session?.userId) throw new HttpException('未登录', HttpStatus.UNAUTHORIZED);
    const rows: Array<SessionUser & { disabled: boolean }> = await this.ds.query(
      'SELECT id, username, role, disabled FROM users WHERE id=$1',
      [req.session.userId],
    );
    const user = rows[0];
    if (!user) throw new HttpException('登录已失效', HttpStatus.UNAUTHORIZED);
    if (user.disabled) throw new HttpException('账号已停用', HttpStatus.UNAUTHORIZED);
    req.user = { id: user.id, username: user.username, role: user.role };
    return true;
  }
}
