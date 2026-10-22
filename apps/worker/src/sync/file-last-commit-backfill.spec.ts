import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    // 判据版本标记：从未按当前判据回填过的项目也要重跑（新项目/旧部署自愈入口）
    expect(gapSql).toContain("s.detail->>'criteriaVersion'");
    expect(gapSql).toContain("s.detail->>'knownPathsAvailable'");
    const pageCalls = (ds.query as unknown as { mock: { calls: Array<[string, unknown[]]> } }).mock.calls
      .filter(([sql]) => sql.startsWith('SELECT id, revision, changed_files'));
    expect(pageCalls[0][0]).toContain('LIMIT 1000');
    expect(pageCalls[0][1]).toEqual([7, 0]);
    expect(pageCalls[1][1]).toEqual([7, 11]);
    expect(writes[0].params).toEqual([7, 1, ['a.c']]);
    expect(audits).toContainEqual({
      status: 'info',
      detail: {
        phase: 'file-revisions-backfill',
        criteriaVersion: 2,
        knownPathsAvailable: false,
        scanned: 1, written: 1,
      },
    });
  });

  it('工作副本可用 → knownPathsAvailable=true 且 /trunk/ 路径按存在性收进索引', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-bf-first-'));
    try {
      mkdirSync(join(root, 'a'), { recursive: true });
      writeFileSync(join(root, 'a', 'b.c'), 'x');
      const { ds, writes, audits } = makeDs({
        pages: [[{ id: 11, revision: 1, changed_files: ['/trunk/a/b.c'] }], []],
      });
      const resolver = {
        repositoryRootOf: vi.fn(async () => 'https://svn.example/repo'),
        workingCopyOf: vi.fn(async () => root),
      };

      await runFileLastCommitBackfill(ds, resolver);

      expect(writes[0].params).toEqual([7, 1, ['a', 'a/b.c']]);
      expect(audits).toContainEqual({
        status: 'info',
        detail: {
          phase: 'file-revisions-backfill',
          criteriaVersion: 2,
          knownPathsAvailable: true,
          scanned: 1, written: 2,
        },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('repositoryRoot 不可用（无法判定项目边界）→ 不做全量 readdir，记 knownPathsAvailable=false', async () => {
    const { ds, audits } = makeDs({
      pages: [[{ id: 11, revision: 1, changed_files: ['/proj/a.c'] }], []],
    });
    const workingCopyOf = vi.fn(async () => '/never/read');
    const resolver = { repositoryRootOf: vi.fn(async () => undefined), workingCopyOf };

    await runFileLastCommitBackfill(ds, resolver);

    expect(workingCopyOf).not.toHaveBeenCalled();
    expect(audits.some((a) => a.detail.knownPathsAvailable === false)).toBe(true);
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
 * `/trunk/` 回退的判据集合（design 第 9.5 节）：**项目工作副本里实际存在的相对路径**。
 *
 * 工作副本的相对路径集合正是「项目内路径」的定义——比任何提交史推导都准
 * （分支创建点之前的纯祖先文件从未在 branch 形态提交里出现过 → 提交史交叉验证增量 0）。
 */
describe('runFileLastCommitBackfill：/trunk/ 回退的工作副本存在性判据', () => {
  const fg100 = {
    id: 9, svnUrl: 'https://svn.example/ramips_dd_app/branches_mt7620',
  } as ProjectEntity;

  const makeFg100Ds = (opts: {
    pages?: Array<Array<{ id: number; revision: number; changed_files: string[] }>>;
  } = {}) => {
    const writes: Write[] = [];
    const pages = [...(opts.pages ?? [])];
    const ds = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM projects p')) return [{ id: 9 }];
        if (sql.startsWith('SELECT id, revision, changed_files')) return pages.shift() ?? [];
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

  it('工作副本里有 → /trunk/ 路径收进索引；工作副本里没有 → 丢弃', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-bf-wc-'));
    try {
      mkdirSync(join(root, 'src', 'led', 'sys'), { recursive: true });
      writeFileSync(join(root, 'src', 'led', 'sys', 'Usage.txt'), 'x');

      const { ds, writes } = makeFg100Ds({
        pages: [[{
          id: 1,
          revision: 2,
          changed_files: [
            '/trunk/src/led/sys/Usage.txt',            // 工作副本里有 → 收
            '/trunk/kernel.src/openswan',              // 工作副本里没有 → 丢弃
            '/branches_mt7620/src/led/sys/Usage.txt',  // 精确命中 → 收
          ],
        }], []],
      });
      const resolver = {
        repositoryRootOf: vi.fn(async () => 'https://svn.example/ramips_dd_app'),
        workingCopyOf: vi.fn(async () => root),
      };

      await runFileLastCommitBackfill(ds, resolver);

      const paths = writes[0].params[2] as string[];
      expect(paths).toContain('src/led/sys/Usage.txt');
      expect(paths).toContain('src');
      expect(paths).toContain('src/led');
      expect(paths).toContain('src/led/sys');
      expect(paths).not.toContain('kernel.src/openswan');
      expect(paths).not.toContain('kernel.src');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('工作副本不可用（目录不存在）→ 回退不生效，回填仍完成（精确命中路径照常写）', async () => {
    const { ds, writes } = makeFg100Ds({
      pages: [[{
        id: 1,
        revision: 2,
        changed_files: ['/trunk/src/led/sys/Usage.txt', '/branches_mt7620/src/led/sys/Usage.txt'],
      }], []],
    });
    const resolver = {
      repositoryRootOf: vi.fn(async () => 'https://svn.example/ramips_dd_app'),
      workingCopyOf: vi.fn(async () => join(tmpdir(), 'kb-bf-missing-xyz')),
    };

    await runFileLastCommitBackfill(ds, resolver);

    const paths = writes[0].params[2] as string[];
    // 精确命中的那条照常进索引（精确前缀判定不受回退影响）
    expect(paths).toContain('src/led/sys/Usage.txt');
    expect(writes[0].params[0]).toBe(9);
  });

  it('resolver 未提供 workingCopyOf → 回退不生效，回填仍完成', async () => {
    const { ds, writes } = makeFg100Ds({
      pages: [[{
        id: 1,
        revision: 2,
        changed_files: ['/trunk/src/led/sys/Usage.txt', '/branches_mt7620/src/a.c'],
      }], []],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/ramips_dd_app') };

    await runFileLastCommitBackfill(ds, resolver);

    // /trunk/ 那条不收；精确命中的那条照常进索引
    const paths = writes[0].params[2] as string[];
    expect(paths).toContain('src/a.c');
    expect(paths).not.toContain('src/led/sys/Usage.txt');
  });
});
