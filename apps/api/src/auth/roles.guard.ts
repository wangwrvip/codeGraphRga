import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { ROLES_KEY } from './roles.decorator';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Array<'admin' | 'user'>>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!required?.length) return true;
    const req = ctx.switchToHttp().getRequest();
    const rows: Array<{ id: number; role: 'admin' | 'user'; username: string }> = await this.ds.query(
      'SELECT id, username, role FROM users WHERE id=$1',
      [req.session.userId],
    );
    const user = rows[0];
    if (!user || !required.includes(user.role)) {
      throw new HttpException('需要管理员权限', HttpStatus.FORBIDDEN);
    }
    req.user = user;
    return true;
  }
}
