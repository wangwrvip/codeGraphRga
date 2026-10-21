import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { ProjectEntity } from '@kb/db';
import { runFileLastCommitBackfill } from './file-last-commit-backfill';

const project = {
  id: 7, svnUrl: 'https://svn.example/repo/proj',
} as ProjectEntity;

interface Write { sql: string; params: unknown[] }

function makeDs(opts: {
  gapIds?: number[];
  pages?: Array<Array<{ id: number; revision: number; changed_files: string[] }>>;
  audits?: Array<{ status: string; detail: Record<string, unknown> }>;
  writes?: Write[];
  failProjectIds?: number[];
} = {}) {
  const writes = opts.writes ?? [];
  const audits = opts.audits ?? [];
  const pages = [...(opts.pages ?? [])];
  const gapIds = opts.gapIds ?? [7];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM projects p')) return gapIds.map((id) => ({ id }));
      if (sql.startsWith('SELECT id, revision, changed_files')) {
        if ((opts.failProjectIds ?? []).includes(Number(params[0]))) throw new Error('commit scan boom');
        return pages.shift() ?? [];
      }
      if (sql.startsWith('INSERT INTO file_last_commits')) {
        writes.push({ sql, params });
        return [];
      }
      if (sql.startsWith('INSERT INTO sync_events')) {
        audits.push({ status: String(params[2]), detail: JSON.parse(String(params[3])) });
        return [];
      }
      return [];
    }),
    getRepository: vi.fn(() => ({
      findOneByOrFail: vi.fn(async ({ id }: { id: number }) => ({ ...project, id })),
    })),
  } as unknown as DataSource;
  return { ds, writes, audits };
}

describe('runFileLastCommitBackfill', () => {
  it('缺口判定 SQL、1000/批分页与成功审计', async () => {
    const { ds, writes, audits } = makeDs({
      pages: [
        [{ id: 11, revision: 1, changed_files: ['/proj/a.c'] }],
        [],
      ],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/repo') };

    await runFileLastCommitBackfill(ds, resolver);

    const gapSql = String((ds.query as unknown as { mock: { calls: Array<[string]> } }).mock.calls[0][0]);
    expect(gapSql).toContain('LEFT JOIN');
    expect(gapSql).toContain('f.max_rev < c.max_rev');
    const pageCalls = (ds.query as unknown as { mock: { calls: Array<[string, unknown[]]> } }).mock.calls
      .filter(([sql]) => sql.startsWith('SELECT id, revision, changed_files'));
    expect(pageCalls[0][0]).toContain('LIMIT 1000');
    expect(pageCalls[0][1]).toEqual([7, 0]);
    expect(pageCalls[1][1]).toEqual([7, 11]);
    expect(writes[0].params).toEqual([7, 1, ['a.c']]);
    expect(audits).toContainEqual({
      status: 'info',
      detail: { phase: 'file-revisions-backfill', scanned: 1, written: 1 },
    });
  });

  it('重复执行结果不变（单调 upsert）', async () => {
    const state = new Map<string, number>();
    const writes: Write[] = [];
    const ds = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM projects p')) return [{ id: 7 }];
        if (sql.startsWith('SELECT id, revision, changed_files')) {
          // 第二批（游标 11 之后）必须为空，否则回填循环不会终止
          return Number(params[1]) === 0
            ? [{ id: 11, revision: 1, changed_files: ['/proj/a.c'] }]
            : [];
        }
        if (sql.startsWith('INSERT INTO file_last_commits')) {
          writes.push({ sql, params });
          for (const p of params[2] as string[]) {
            if ((state.get(p) ?? 0) < Number(params[1])) state.set(p, Number(params[1]));
          }
          return [];
        }
        return [];
      }),
      getRepository: vi.fn(() => ({ findOneByOrFail: vi.fn(async () => project) })),
    } as unknown as DataSource;
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/repo') };

    await runFileLastCommitBackfill(ds, resolver);
    const first = new Map(state);
    await runFileLastCommitBackfill(ds, resolver);

    expect(writes).toHaveLength(2);
    expect(state).toEqual(first);
  });

  it('svn info 失败：回退 toProjectRelativePath，仍完成回填', async () => {
    const { ds, writes } = makeDs({
      pages: [[{ id: 11, revision: 1, changed_files: ['/proj/a.c'] }], []],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => { throw new Error('svn down'); }) };

    await runFileLastCommitBackfill(ds, resolver);

    expect(writes[0].params).toEqual([7, 1, ['a.c']]);
  });

  it('单项目失败不影响下一个项目', async () => {
    const { ds, writes, audits } = makeDs({
      gapIds: [7, 8],
      pages: [[{ id: 21, revision: 2, changed_files: ['/proj/b.c'] }], []],
      failProjectIds: [7],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/repo') };

    await runFileLastCommitBackfill(ds, resolver);

    expect(audits.some((a) => a.status === 'error'
      && a.detail.phase === 'file-revisions-backfill')).toBe(true);
    expect(writes.some((w) => Number(w.params[0]) === 8)).toBe(true);
  });
});
