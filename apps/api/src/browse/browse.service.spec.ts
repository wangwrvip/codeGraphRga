import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';

const fsMocks = vi.hoisted(() => ({
  readdir: vi.fn(),
  stat: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  readdir: fsMocks.readdir,
  stat: fsMocks.stat,
  open: vi.fn(),
  readFile: vi.fn(),
}));

vi.mock('../common/project-row', () => ({
  getProjectRow: vi.fn(async () => ({ id: 7, svn_url: 'https://svn.example/repo', product_slug: 'p', slug: 's' })),
  workdirOf: vi.fn(() => '/wc'),
}));

vi.mock('./safe-path', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./safe-path')>();
  return { ...actual, assertRealpathInside: vi.fn(async () => undefined) };
});

import { BrowseService } from './browse.service';

function dirent(name: string, kind: 'dir' | 'file') {
  return { name, isDirectory: () => kind === 'dir', isFile: () => kind === 'file' };
}

function makeDs(indexRows: unknown[], asOfRows: unknown[] = [{ t: '2026-10-20T10:00:00Z' }]) {
  return {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM file_last_commits f')) return indexRows;
      if (sql.includes('FROM sync_events')) return asOfRows;
      return [];
    }),
  } as unknown as DataSource;
}

function callsOf(ds: DataSource) {
  return (ds.query as unknown as { mock: { calls: Array<[string, unknown[]]> } }).mock.calls;
}

describe('BrowseService.tree：最后提交信息', () => {
  beforeEach(() => {
    fsMocks.readdir.mockReset();
    fsMocks.stat.mockReset();
  });

  it('文件与目录命中索引：返回 lastCommit / dirLastCommits / asOf，dirs 仍是 string[]', async () => {
    fsMocks.readdir.mockResolvedValue([dirent('sub', 'dir'), dirent('a.c', 'file')]);
    fsMocks.stat.mockResolvedValue({ size: 12 });
    const ds = makeDs([
      { path: 'sub', revision: 2, author: 'bob', commit_date: '2026-10-20T09:30:00Z', message: 'dir change' },
      { path: 'a.c', revision: 1, author: 'alice', commit_date: '2026-10-20T09:00:00Z', message: 'first' },
    ]);

    const r = await new BrowseService(ds).tree(7, '');

    expect(r.dirs).toEqual(['sub']);
    expect(typeof r.dirs[0]).toBe('string');
    expect(r.files).toEqual([{
      name: 'a.c', size: 12,
      lastCommit: { revision: 1, author: 'alice', date: '2026-10-20T09:00:00.000Z', message: 'first' },
    }]);
    expect(r.dirLastCommits).toEqual({
      sub: { revision: 2, author: 'bob', date: '2026-10-20T09:30:00.000Z', message: 'dir change' },
    });
    expect(r.asOf).toBe('2026-10-20T10:00:00.000Z');

    const idx = callsOf(ds).find(([sql]) => sql.includes('FROM file_last_commits f'))!;
    expect(idx[1]).toEqual([7, ['sub', 'a.c']]);
    expect(idx[0]).toContain('LEFT(c.message, 200)');
  });

  it('索引缺失 / join 缺失：lastCommit 为 null，目录映射为空对象', async () => {
    fsMocks.readdir.mockResolvedValue([dirent('sub', 'dir'), dirent('a.c', 'file')]);
    fsMocks.stat.mockResolvedValue({ size: 1 });
    const ds = makeDs([], [{ t: null }]);

    const r = await new BrowseService(ds).tree(7, '');

    expect(r.files[0].lastCommit).toBeNull();
    expect(r.dirLastCommits).toEqual({});
    expect(r.asOf).toBeNull();
  });

  it('空目录：仍返回完整结构，且只查 asOf、不查索引', async () => {
    fsMocks.readdir.mockResolvedValue([]);
    const ds = makeDs([]);

    const r = await new BrowseService(ds).tree(7, '');

    expect(r).toEqual({ dirs: [], files: [], dirLastCommits: {}, asOf: '2026-10-20T10:00:00.000Z' });
    expect(callsOf(ds).some(([sql]) => sql.includes('FROM file_last_commits f'))).toBe(false);
  });

  it('子目录 rel 拼出项目相对路径；message 为 NULL 归一为空串', async () => {
    fsMocks.readdir.mockResolvedValue([dirent('b.c', 'file')]);
    fsMocks.stat.mockResolvedValue({ size: 3 });
    const ds = makeDs([
      { path: 'sub/b.c', revision: 5, author: 'c', commit_date: '2026-10-20T08:00:00Z', message: null },
    ]);

    const r = await new BrowseService(ds).tree(7, 'sub');

    expect(r.files[0].lastCommit).toEqual({
      revision: 5, author: 'c', date: '2026-10-20T08:00:00.000Z', message: '',
    });
    const idx = callsOf(ds).find(([sql]) => sql.includes('FROM file_last_commits f'))!;
    expect(idx[1]).toEqual([7, ['sub/b.c']]);
  });

  it('rel 含 .. ：索引路径与实际读取目录一致（消解 .. 后再查）', async () => {
    fsMocks.readdir.mockResolvedValue([dirent('a.c', 'file')]);
    fsMocks.stat.mockResolvedValue({ size: 1 });
    const ds = makeDs([
      { path: 'x/a.c', revision: 3, author: 'c', commit_date: '2026-10-20T08:00:00Z', message: 'm' },
    ]);

    const r = await new BrowseService(ds).tree(7, 'sub/../x');

    expect(r.files[0].lastCommit).toMatchObject({ revision: 3 });
    const idx = callsOf(ds).find(([sql]) => sql.includes('FROM file_last_commits f'))!;
    expect(idx[1]).toEqual([7, ['x/a.c']]);   // 不是 'sub/../x/a.c'
  });

  // 目录名可能是 __proto__（SVN 里合法，非隐藏项）。若 dirLastCommits 用普通对象字面量装配，
  // `obj['__proto__'] = brief` 会改写原型而不是建自有属性 → 该目录从 JSON 响应里消失，
  // 且未命中的键会返回 truthy 的原型对象 → 前端 firstLine() 抛 TypeError 整页崩。
  it('目录名为 __proto__ 时不被原型链吞掉（原型污染防护）', async () => {
    fsMocks.readdir.mockResolvedValue([dirent('__proto__', 'dir'), dirent('a.c', 'file')]);
    fsMocks.stat.mockResolvedValue({ size: 1 });
    const ds = makeDs([
      { path: '__proto__', revision: 5, author: 'x', commit_date: '2026-10-20T08:00:00Z', message: 'm' },
    ]);

    const r = await new BrowseService(ds).tree(7, '');

    // 该目录的提交信息必须真的在响应里（自有属性，非原型继承）
    expect(Object.prototype.hasOwnProperty.call(r.dirLastCommits, '__proto__')).toBe(true);
    expect((r.dirLastCommits as Record<string, { revision: number }>)['__proto__']?.revision).toBe(5);
    // 序列化后仍在（前端拿得到）
    const wire = JSON.parse(JSON.stringify(r.dirLastCommits));
    expect(Object.prototype.hasOwnProperty.call(wire, '__proto__')).toBe(true);
    expect(wire['__proto__'].revision).toBe(5);
    // 未命中的键必须是 undefined，不能返回被污染的原型对象（否则前端拿到 truthy 的假 lastCommit）
    expect((r.dirLastCommits as Record<string, unknown>)['not-hit']).toBeUndefined();
    // 修复前 __proto__ 被改成 brief → brief 的键（revision/message…）会被所有未命中键继承
    expect((r.dirLastCommits as Record<string, unknown>)['revision']).toBeUndefined();
    expect((r.dirLastCommits as Record<string, unknown>)['message']).toBeUndefined();
  });
});
