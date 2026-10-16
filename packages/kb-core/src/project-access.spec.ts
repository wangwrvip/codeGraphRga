import { describe, expect, it, vi } from 'vitest';
import { canAccess, visibleProjectIds, type Viewer } from './project-access';
import { listProjectMetas } from './projects-meta';

/** fake DataSource：queue 里的对象按 query 调用顺序依次作为返回值 */
function makeDs(...queue: unknown[]) {
  const query = vi.fn();
  for (const item of queue) query.mockImplementationOnce(async () => item);
  return { query } as unknown as import('typeorm').DataSource;
}

const admin: Viewer = { id: 1, role: 'admin' };
const user: Viewer = { id: 7, role: 'user' };

describe('canAccess', () => {
  it('admin 短路：恒 true 且不查库（全局约束 3）', async () => {
    const ds = makeDs(); // queue 为空：任何 query 调用都会让断言暴露
    await expect(canAccess(ds, admin, 42)).resolves.toBe(true);
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('user 名单命中 → true（SQL 形状断言）', async () => {
    const ds = makeDs([{ ok: 1 }]);
    await expect(canAccess(ds, user, 42)).resolves.toBe(true);
    expect(ds.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM project_user_access'),
      [42, 7],
    );
  });

  it('user 名单未命中（空结果）→ false', async () => {
    const ds = makeDs([]);
    await expect(canAccess(ds, user, 42)).resolves.toBe(false);
  });
});

describe('visibleProjectIds', () => {
  it('admin → null 哨兵（不查库）', async () => {
    const ds = makeDs();
    await expect(visibleProjectIds(ds, admin)).resolves.toBeNull();
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('user → 命中项目 id 数组（pg BIGSERIAL/INT 经 Number 归一为 number）', async () => {
    const ds = makeDs([{ project_id: 3 }, { project_id: 9 }]);
    await expect(visibleProjectIds(ds, user)).resolves.toEqual([3, 9]);
  });

  it('user 无任何命中 → 空数组（不是 null）', async () => {
    const ds = makeDs([]);
    await expect(visibleProjectIds(ds, user)).resolves.toEqual([]);
  });
});

describe('listProjectMetas(ds, viewer?)', () => {
  it('user → SQL JOIN project_user_access 且带 user id 参数', async () => {
    const ds = makeDs([]);
    await listProjectMetas(ds, user);
    expect(vi.mocked(ds.query).mock.calls[0][0]).toContain('JOIN project_user_access');
    expect(vi.mocked(ds.query).mock.calls[0][1]).toEqual([7]);
  });

  it('不传 viewer / 传 admin → 既有全量 SQL（无 JOIN，零破坏）', async () => {
    const dsAdmin = makeDs([]);
    await listProjectMetas(dsAdmin, admin);
    expect(vi.mocked(dsAdmin.query).mock.calls[0][0]).not.toContain('project_user_access');
    const dsNone = makeDs([]);
    await listProjectMetas(dsNone);
    expect(vi.mocked(dsNone.query).mock.calls[0][0]).not.toContain('project_user_access');
  });

  // project-disable 读侧标注：disabled_at 的映射两分支（读侧只标注不隐藏 ⇒ 行不因停用被剔除）
  it('disabled_at 非 NULL → disabledAt 为 ISO 字符串（停用标注）', async () => {
    const at = '2026-10-16T03:04:05.000Z';
    const ds = makeDs([{
      product_id: 1, product_slug: 'p', project_id: 2, project_slug: 'x', project_name: 'X',
      index_status: 'ready', last_synced_rev: 102, disabled_at: at,
    }]);
    const [m] = await listProjectMetas(ds);
    expect(typeof m.disabledAt).toBe('string');
    expect(m.disabledAt).toBe(new Date(at).toISOString());
  });

  it('disabled_at 为 NULL → disabledAt 恰为 null（启用中，不是 undefined）', async () => {
    const ds = makeDs([{
      product_id: 1, product_slug: 'p', project_id: 2, project_slug: 'x', project_name: 'X',
      index_status: 'ready', last_synced_rev: null, disabled_at: null,
    }]);
    const [m] = await listProjectMetas(ds);
    expect(m.disabledAt).toBeNull();
  });
});
