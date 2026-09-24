import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { canAccess } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { SessionUser } from '../auth/sessions.guard';

/**
 * 项目访问守卫（design §4.1，方案 A 守卫集中制）：挂在路径参数含项目 id 的用户侧控制器。
 *
 * 挂载形态两种（project-admin-delegation design §2）：
 * - 控制器级：用户侧只读控制器（search/browse/history/reviews/qa 等全类 @UseGuards）；
 * - 方法级：管理面委托路由——类级 @Roles('admin') 兜底之外，方法级 @Roles('admin','user')
 *   先放过 RolesGuard（getAllAndOverride 方法元数据覆盖类级），再由本守卫执行真正授权。
 *   判定语义单一来源（canAccess），不因挂载层级漂移。
 *
 * - 全局 SessionsGuard 先行（APP_GUARD 顺序），req.user 已就位——每请求恰好一次用户查询的总账不破；
 * - admin 直接放行（短路在判定函数内，不查库）；无 :id 参数（列表路由）直通，过滤在 service；
 * - id 非正整数或超 int4 上界 → 404（守卫先于 ParseIntPipe 运行，同形语义不受管道异常形状影响）；
 * - 未授权 → 404 {message:'项目不存在'}——与 ProjectsService.get 抛出的 404 逐字一致，
 *   未授权与不存在同形（防枚举）。
 * 约定：路径参数名恒为 id（既有控制器实证一致；新控制器若改参数名需显式断言，design §9）。
 */
@Injectable()
export class ProjectAccessGuard implements CanActivate {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const user = req.user as SessionUser | undefined;
    // 防御性失败关闭：SessionsGuard 必先运行并写 req.user；顺序被改坏时按未登录拒绝
    if (!user) throw new HttpException('未登录', HttpStatus.UNAUTHORIZED);
    if (user.role === 'admin') return true;
    const id = req.params?.id;
    if (id === undefined) return true; // 列表路由（无 :id）直通
    const n = Number(id);
    // 超 int4 上界的 id（projects.id 是 int4）库里不可能存在：放行会打到 PG 报 22P02/22003
    // 变 500——按既有「无效 id」同一路径同形 404（最终审查 F3）。
    if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    if (!(await canAccess(this.ds, { id: user.id, role: user.role }, n))) {
      throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    }
    return true;
  }
}
