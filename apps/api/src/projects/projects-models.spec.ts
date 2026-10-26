import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { ProjectsService } from './projects.service';

/** 归一后模型登记的三个断言面：403 零查库 / 归一落库 / 上限拒绝（fake ds 记录全部 query） */
function makeService(rows: Record<string, unknown>[] = [{ id: 1, slug: 'p', name: 'p', status: 'ready', index_status: 'ready' }]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (/^UPDATE projects/.test(sql)) return [{ id: 1 }];
      if (/FROM projects p JOIN products pr/.test(sql)) return rows;
      if (/^SELECT default_reviewer_ids|^SELECT disabled_at/.test(sql)) return [{}];
      return [];
    }),
  } as unknown as DataSource;
  return { svc: new ProjectsService(ds), calls };
}

const ADMIN = { id: 1, username: 'admin', role: 'admin' } as const;
const MANAGER = { id: 2, username: 'mgr', role: 'user' } as const;

describe('PATCH /admin/projects/:id 的 models 字段（型号登记）', () => {
  it('非 admin 提交 models → 403 且零查库（INFRA_FIELDS 前置闸）', async () => {
    const { svc, calls } = makeService();
    await expect(svc.update(1, { models: ['f9164-v200'] } as never, MANAGER as never))
      .rejects.toThrow(HttpException);
    expect(calls.length).toBe(0);   // 先于任何 SET 构造与查库
  });

  it('admin 归一落库：trim/去空/去重/排序', async () => {
    const { svc, calls } = makeService();
    await svc.update(1, { models: [' f9164-v200 ', 'NVR120', 'f9164-v200', ''] } as never, ADMIN as never);
    const update = calls.find((c) => c.sql.startsWith('UPDATE projects'));
    expect(update?.params[0]).toEqual(['NVR120', 'f9164-v200']);
    expect(update?.sql).toContain('models=');
  });

  it('空数组=清空登记（合法，落 []）；超 50 项 400；单项超 64 字符 400', async () => {
    const { svc, calls } = makeService();
    await svc.update(1, { models: [] } as never, ADMIN as never);
    expect(calls.find((c) => c.sql.startsWith('UPDATE projects'))?.params[0]).toEqual([]);
    await expect(svc.update(1, { models: Array.from({ length: 51 }, (_, i) => `m${i}`) } as never, ADMIN as never))
      .rejects.toThrow(/最多 50 项/);
    await expect(svc.update(1, { models: ['x'.repeat(65)] } as never, ADMIN as never))
      .rejects.toThrow(/64 字符/);
  });
});
