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
  knownRows?: Array<{ raw: string }>;
  knownFails?: boolean;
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
      if (sql.includes('jsonb_array_elements_text')) {
        if (opts.knownFails) throw new Error('known paths boom');
        return opts.knownRows ?? [];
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

/**
 * `/trunk/` 回退的交叉验证集合（design 第 7.4 节）：回填是**全量扫描**，天然拿得到
 * 「项目已知路径集合」——该项目 commits.changed_files 里**精确前缀命中**的项目相对路径。
 * 集合只含精确命中 → 不自举 → trunk 独有路径不会被误收。
 */
describe('runFileLastCommitBackfill：/trunk/ 回退的 knownPaths 交叉验证', () => {
  const fg100 = {
    id: 9, svnUrl: 'https://svn.example/ramips_dd_app/branches_mt7620',
  } as ProjectEntity;

  const makeFg100Ds = (opts: {
    knownRows?: Array<{ raw: string }>;
    knownFails?: boolean;
    pages?: Array<Array<{ id: number; revision: number; changed_files: string[] }>>;
  } = {}) => {
    const writes: Write[] = [];
    const pages = [...(opts.pages ?? [])];
    const ds = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM projects p')) return [{ id: 9 }];
        if (sql.startsWith('SELECT id, revision, changed_files')) return pages.shift() ?? [];
        if (sql.includes('jsonb_array_elements_text')) {
          if (opts.knownFails) throw new Error('known paths boom');
          return opts.knownRows ?? [];
        }
        if (sql.startsWith('INSERT INTO file_last_commits')) {
          writes.push({ sql, params });
          return [];
        }
        return [];
      }),
      getRepository: vi.fn(() => ({
        findOneByOrFail: vi.fn(async () => fg100),
      })),
    } as unknown as DataSource;
    return { ds, writes };
  };

  it('knownPaths 命中 → /trunk/ 路径收进索引；不在集合里 → 丢弃', async () => {
    const { ds, writes } = makeFg100Ds({
      // 已知路径集合：只含精确前缀命中（/branches_mt7620/...）的结果
      knownRows: [{ raw: '/branches_mt7620/src/led/sys/Usage.txt' }],
      pages: [[{
        id: 1,
        revision: 2,
        changed_files: [
          '/trunk/src/led/sys/Usage.txt',      // ∈ knownPaths → 收
          '/trunk/kernel.src/openswan',        // trunk 独有 → 丢弃
          '/branches_mt7620/src/led/sys/Usage.txt',  // 精确命中 → 收
        ],
      }], []],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/ramips_dd_app') };

    await runFileLastCommitBackfill(ds, resolver);

    const paths = writes[0].params[2] as string[];
    expect(paths).toContain('src/led/sys/Usage.txt');
    expect(paths).toContain('src');
    expect(paths).toContain('src/led');
    expect(paths).toContain('src/led/sys');
    expect(paths).not.toContain('kernel.src/openswan');
    expect(paths).not.toContain('kernel.src');
  });

  it('knownPaths 查询失败：回填仍完成（精确命中路径照常写，/trunk/ 路径本轮不收）', async () => {
    const { ds, writes } = makeFg100Ds({
      knownFails: true,
      pages: [[{
        id: 1,
        revision: 2,
        changed_files: ['/trunk/src/led/sys/Usage.txt', '/branches_mt7620/src/led/sys/Usage.txt'],
      }], []],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/ramips_dd_app') };

    await runFileLastCommitBackfill(ds, resolver);

    const paths = writes[0].params[2] as string[];
    expect(paths).toContain('src/led/sys/Usage.txt');
    expect(writes[0].params[0]).toBe(9);
  });
});
