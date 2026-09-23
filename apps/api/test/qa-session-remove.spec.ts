import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { HttpStatus } from '@nestjs/common';
import { QaSessionEntity } from '@kb/db';
import { QaSessionService } from '../src/qa/qa-session.service';

/**
 * 最终审查 F1：remove() 先 findOne 再 delete，并发双删时后者的 delete 影响 0 行，
 * 旧实现无视 affected 仍正常返回（HTTP 204）——资源其实已不存在，用户看到「删成功」
 * 却下一条请求又能读到自己刚「删掉」的会话。期望：affected 0 行时与 findOne 未命中
 * 完全同形地抛 404「会话不存在」（同文案、同异常类型，不新造响应形状）。
 *
 * mock 面只覆盖 remove() 触及的 sessions 仓储（findOne/delete）；viewer 缺省时
 * canAccess 分支不进入，全用例不触真实数据库（access.guard.spec.ts 同款直构手法）。
 */
function makeService(deleteResult: { affected: number | null }) {
  const row = { id: 5, userId: 7, projectId: 1, title: 's', createdAt: new Date(), updatedAt: new Date() };
  const sessions = {
    findOne: vi.fn(async () => row),
    delete: vi.fn(async () => deleteResult),
  };
  const ds = { getRepository: vi.fn((entity: unknown) => (entity === QaSessionEntity ? sessions : {})) };
  return { service: new QaSessionService(ds as never), sessions };
}

describe('QaSessionService.remove 并发双删竞态（最终审查 F1）', () => {
  it('delete 影响 0 行 → 404「会话不存在」（与 findOne 未命中同形）', async () => {
    const { service, sessions } = makeService({ affected: 0 });
    await expect(service.remove(7, 5)).rejects.toMatchObject({
      status: HttpStatus.NOT_FOUND,
      message: '会话不存在',
    });
    expect(sessions.delete).toHaveBeenCalledWith({ id: 5, userId: 7 });
  });

  it('delete 影响 1 行 → 正常完成（常规删除路径不回归）', async () => {
    const { service } = makeService({ affected: 1 });
    await expect(service.remove(7, 5)).resolves.toBeUndefined();
  });
});
