import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { UserRole } from '@kb/shared';
import { ROLES_KEY } from './roles.decorator';
import type { SessionUser } from './sessions.guard';

/**
 * 角色闸：只读 SessionsGuard 挂上的 req.user（design §3），不再自行查库。
 * 防御性：req.user 缺失理论上不可达（SessionsGuard 先注册且必写 req.user 或抛 401），
 * 但若 guard 顺序被后人改坏，这里按未登录 401 失败关闭，而不是放行。
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!required?.length) return true;
    const req = ctx.switchToHttp().getRequest();
    const user = req.user as SessionUser | undefined;
    if (!user) throw new HttpException('未登录', HttpStatus.UNAUTHORIZED);
    if (!required.includes(user.role)) throw new HttpException('需要管理员权限', HttpStatus.FORBIDDEN);
    return true;
  }
}
