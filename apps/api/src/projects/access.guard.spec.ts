import { describe, expect, it, vi } from 'vitest';
import { HttpException, HttpStatus } from '@nestjs/common';
import { ProjectAccessGuard } from './access.guard';

function makeCtx(params: Record<string, string> | undefined, user: unknown) {
  const req = { params, user };
  return { switchToHttp: () => ({ getRequest: () => req }) } as never;
}
/** queue 依次作为 ds.query 返回值；无剩余时 query 返回 [] */
function makeGuard(...queue: unknown[]) {
  const query = vi.fn();
  for (const item of queue) query.mockImplementationOnce(async () => item);
  const guard = new ProjectAccessGuard({ query } as never);
  return { guard, query };
}

const admin = { id: 1, username: 'a', role: 'admin' as const };
const user = { id: 7, username: 'u', role: 'user' as const };

describe('ProjectAccessGuard', () => {
  it('admin 直接放行且不查库（硬约束 3）', async () => {
    const { guard, query } = makeGuard();
    await expect(guard.canActivate(makeCtx({ id: '42' }, admin))).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it('req.user 缺失 → 401 未登录（防御性失败关闭）', async () => {
    const { guard } = makeGuard();
    await expect(guard.canActivate(makeCtx({ id: '42' }, undefined))).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('无 :id 参数（列表路由）→ 直通不查库', async () => {
    const { guard, query } = makeGuard();
    await expect(guard.canActivate(makeCtx(undefined, user))).resolves.toBe(true);
    await expect(guard.canActivate(makeCtx({}, user))).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it('id 非正整数 → 404「项目不存在」（与 ProjectsService.get 同文案，先于 ParseIntPipe）', async () => {
    const { guard } = makeGuard();
    for (const bad of ['abc', '1.5', '-3', '0']) {
      await expect(guard.canActivate(makeCtx({ id: bad }, user))).rejects.toMatchObject({
        status: HttpStatus.NOT_FOUND,
        message: '项目不存在',
      });
    }
  });

  it('id 超 int4 上界 → 404「项目不存在」且不查库（防 PG 22P02/22003 变 500，最终审查 F3）', async () => {
    const { guard, query } = makeGuard();
    // 1e20（Number 解析后失精但仍为整数）、int4 上界 +1、3e9：库里都不可能有对应行，
    // 放行只会让 canAccess 的查询打到 PG 报超出整型范围 → 500，必须按无效 id 同形 404
    for (const bad of ['99999999999999999999', '2147483648', '3000000000']) {
      await expect(guard.canActivate(makeCtx({ id: bad }, user))).rejects.toMatchObject({
        status: HttpStatus.NOT_FOUND,
        message: '项目不存在',
      });
    }
    expect(query).not.toHaveBeenCalled();
  });

  it('user 名单命中 → 放行（查库一次，参数 [42, 7]）', async () => {
    const { guard, query } = makeGuard([{ ok: 1 }]);
    await expect(guard.canActivate(makeCtx({ id: '42' }, user))).resolves.toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('project_user_access'), [42, 7]);
  });

  it('user 未命中 → 404 {message:"项目不存在"}（同形承诺，硬约束 2）', async () => {
    const { guard } = makeGuard([]);
    const err = await guard.canActivate(makeCtx({ id: '42' }, user)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(HttpStatus.NOT_FOUND);
    // @nestjs/common@10/11 的 HttpException 均无 getMessage()：文案经 initMessage() 落在 Error.message，
    // 默认异常过滤器即以它写响应体 message 字段——断言同一来源即断言同形承诺
    expect((err as HttpException).message).toBe('项目不存在');
  });
});
