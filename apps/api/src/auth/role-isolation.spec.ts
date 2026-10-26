import 'reflect-metadata';
import { HttpException, HttpStatus } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { canAccess } from '@kb/kb-core';
import type { UserRole } from '@kb/shared';
import { ROLES_KEY } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import { CustomizationsController } from '../customizations/customizations.controller';
import { CustomizationEntryController } from '../customization-entry/customization-entry.controller';
import { ProjectsReadController } from '../projects/projects.read.controller';

function rolesOf(target: object, propertyKey?: string): UserRole[] | undefined {
  // 方法级元数据由编译后的装饰器落在方法函数自身（而非 prototype+key）——从函数上取
  return propertyKey
    ? Reflect.getMetadata(ROLES_KEY, (target as Record<string, unknown>)[propertyKey!])
    : Reflect.getMetadata(ROLES_KEY, target);
}

/** 直打 RolesGuard（守卫逻辑零改动的行为证明） */
function guardFor(required: UserRole[]): RolesGuard {
  const reflector = { getAllAndOverride: () => required } as unknown as Reflector;
  return new RolesGuard(reflector);
}
function ctxFor(role: UserRole): ExecutionContext {
  return {
    // 真实守卫会急切求值 [ctx.getHandler(), ctx.getClass()]——桩必须齐全
    getHandler: () => function handler() {},
    getClass: () => class Cls {},
    switchToHttp: () => ({ getRequest: () => ({ user: { id: 1, username: 'x', role } }) }),
  } as unknown as ExecutionContext;
}

describe('角色隔离矩阵（customizer 零既有能力）', () => {
  it('customizer 调 @Roles(admin,user) 端点 → 403（如 /admin/projects/:id/customizations）', () => {
    expect(rolesOf(CustomizationsController.prototype, 'create')).toEqual(['admin', 'user']);
    expect(() => guardFor(['admin', 'user']).canActivate(ctxFor('customizer'))).toThrow(HttpException);
    try {
      guardFor(['admin', 'user']).canActivate(ctxFor('customizer'));
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(HttpStatus.FORBIDDEN);
    }
  });

  it('customizer 调 @Roles(admin) 端点 → 403（如 /admin/users、/admin/projects 写面）', () => {
    expect(() => guardFor(['admin']).canActivate(ctxFor('customizer'))).toThrow(HttpException);
  });

  it('/projects/:id（无 @Roles + ProjectAccessGuard）→ customizer 走 canAccess 白名单必空 → 404 同形', async () => {
    expect(rolesOf(ProjectsReadController)).toBeUndefined();   // 登录可读，无角色闸
    const ds = { query: vi.fn(async () => []) } as unknown as DataSource;   // 白名单空
    expect(await canAccess(ds, { id: 9, role: 'customizer' }, 1)).toBe(false);
    expect(await canAccess(ds, { id: 9, role: 'admin' }, 1)).toBe(true);   // admin 短路不查库
  });

  it('顶层 /customizations：类级 @Roles(admin,customizer)——user 403、customizer/admin 放行', () => {
    expect(rolesOf(CustomizationEntryController)).toEqual(['admin', 'customizer']);
    expect(() => guardFor(['admin', 'customizer']).canActivate(ctxFor('user'))).toThrow(HttpException);
    expect(guardFor(['admin', 'customizer']).canActivate(ctxFor('customizer'))).toBe(true);
  });
});
