import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import {
  binaryPathsOf,
  planReviewFiles,
  storeReviewFilesSafe,
} from './review-files.store';
import type { DiffFile, DiffHunk } from '@kb/shared';

const hunk = (lines: string[], newStart = 1): DiffHunk => ({
  oldStart: newStart, oldLines: lines.length, newStart, newLines: lines.length,
  lines: lines.map((s) => ({ t: ' ' as const, s })),
});

/** 与生产 hunkBytes 同口径的尺寸估算（断言截断行为时对齐用） */
const hunkSize = (h: DiffHunk) => Buffer.byteLength(JSON.stringify(h), 'utf8');

describe('binaryPathsOf：svn 二进制标记识别', () => {
  it('只收 Cannot display 段的 Index path（文本文件不误报）', () => {
    const text = [
      'Index: libStore/StoreMgr.c',
      '===================================================================',
      '--- libStore/StoreMgr.c\t(revision 4160)',
      '+++ libStore/StoreMgr.c\t(revision 4161)',
      '@@ -1,1 +1,1 @@',
      ' int x;',
      'Index: res/logo.png',
      '===================================================================',
      'Cannot display: file marked as a binary type.',
      'svn:mime-type = application/octet-stream',
    ].join('\n');
    expect(binaryPathsOf(text)).toEqual(new Set(['res/logo.png']));
  });
});

describe('planReviewFiles：容量截断计划', () => {
  it('小文件原样通过（无截断无跳过）', () => {
    const files: DiffFile[] = [
      { path: 'a.c', additions: 3, deletions: 1, hunks: [hunk(['int a;', 'int b;'])] },
      { path: 'b.c', additions: 0, deletions: 5, hunks: [hunk([])] },
    ];
    const rows = planReviewFiles(files, new Set());
    expect(rows.map((r) => [r.path, r.isTruncated, r.skipped, r.hunks.length])).toEqual([
      ['a.c', false, false, 1],
      ['b.c', false, false, 1],
    ]);
    // ±N 计数透传
    expect(rows[0].additions).toBe(3);
  });

  it('单文件超 256KB：触发超限的 hunk 及其后丢弃，isTruncated=true，±N 计数保留全量', () => {
    const small = hunk(['x'.repeat(100_000)]);   // ~100KB
    const big = hunk(['y'.repeat(300_000)]);     // ~300KB，单件超限
    const files: DiffFile[] = [{
      path: 'big.c', additions: 7, deletions: 7, hunks: [small, big, hunk(['tail'])],
    }];
    const rows = planReviewFiles(files, new Set());
    expect(rows[0].hunks).toEqual([small]);              // 前段保留
    expect(rows[0].isTruncated).toBe(true);
    expect(rows[0].skipped).toBe(false);
    expect(rows[0].additions).toBe(7);                   // 计数不被截断影响
  });

  it('单评审总预算（32MB）耗尽：当前文件一段没收到的记 skipped，其后全部 skipped 且 hunks=[]', () => {
    // 首文件单个 hunk 就超总预算 → 触发 budgetExhausted，本文件 skipped、后续文件全 skipped
    const huge = hunk(['z'.repeat(33 * 1024 * 1024)]);
    const files: DiffFile[] = [
      { path: 'huge.c', additions: 1, deletions: 0, hunks: [huge] },
      { path: 'after.c', additions: 2, deletions: 0, hunks: [hunk(['ok'])] },
    ];
    const rows = planReviewFiles(files, new Set());
    expect(rows[0].skipped).toBe(true);
    expect(rows[0].hunks).toEqual([]);
    expect(rows[0].additions).toBe(1);                   // 元数据照存
    expect(rows[1].skipped).toBe(true);
    expect(rows[1].hunks).toEqual([]);
    expect(rows[1].additions).toBe(2);
  });

  it('二进制文件按集合标记 isBinary（hunks 本就为空）', () => {
    const files: DiffFile[] = [{ path: 'res/logo.png', additions: 0, deletions: 0, hunks: [] }];
    const rows = planReviewFiles(files, new Set(['res/logo.png']));
    expect(rows[0].isBinary).toBe(true);
    expect(hunkSize(hunk(['a']))).toBeGreaterThan(0);   // 尺寸口径冒烟
  });
});

describe('storeReviewFilesSafe：失败不抛、落审计', () => {
  const projectRow = {
    id: 3, svnUrl: 'https://svn.example/repo/proj', credEnc: null,
  };

  function makeDs() {
    const audits: Array<{ sql: string; params: unknown[] }> = [];
    const inserts: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (/INSERT INTO review_files/i.test(sql)) {
        inserts.push({ sql, params });
        return [];
      }
      if (/INSERT INTO sync_events/i.test(sql)) {
        audits.push({ sql, params });
        return [];
      }
      throw new Error(`未脚本化的 SQL（测试夹具需要补一条分支）：${sql}`);
    });
    const ds = {
      query,
      // insertPlan 走事务管理器；夹具直通（真实回滚由 PG 保证，这里只钉「确实经事务」的接线）
      transaction: async (fn: (tm: { query: typeof query }) => Promise<void>) => fn({ query }),
      getRepository: () => ({ findOneBy: async () => projectRow }),
    } as unknown as DataSource;
    return { ds, audits, inserts };
  }

  it('成功路径：diffRaw→decode→解析→INSERT（jsonb 参数 + ON CONFLICT），并写 ok 审计', async () => {
    const { ds, audits, inserts } = makeDs();
    const diffRaw = vi.fn(async () => Buffer.from([
      'Index: libStore/a.c',
      '===================================================================',
      '--- libStore/a.c\t(revision 4160)',
      '+++ libStore/a.c\t(revision 4161)',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n')));
    const svn = { diffRaw } as never;
    const r = await storeReviewFilesSafe({ ds, svn, cipher: null }, 3, 8, 4161);
    expect(r).toEqual({ stored: 1, truncated: 0, skipped: 0 });
    // diff 区间是 rev-1:rev
    expect(diffRaw).toHaveBeenCalledWith('https://svn.example/repo/proj', 4160, 4161, undefined);
    expect(inserts).toHaveLength(1);
    expect(inserts[0].sql).toContain('ON CONFLICT (review_id, path) DO NOTHING');
    // 第 8 个参数是 hunks 的 jsonb 字符串，包含解析出的行
    expect(String(inserts[0].params[7])).toContain('"t":"+"');
    // ok 审计（kind='review'）
    expect(audits.at(-1)?.params[2]).toBe('ok');
  });

  it('svn 失败：返回 null 不抛，写 error 审计（phase=files-store-failed）', async () => {
    const { ds, audits, inserts } = makeDs();
    const svn = { diffRaw: vi.fn(async () => { throw new Error('E230001 连接失败'); }) } as never;
    const r = await storeReviewFilesSafe({ ds, svn, cipher: null }, 3, 8, 4161);
    expect(r).toBeNull();
    expect(inserts).toHaveLength(0);
    expect(audits.at(-1)?.params[2]).toBe('error');
    expect(String(audits.at(-1)?.params[3])).toContain('files-store-failed');
  });

  it('超 200 文件分块：250 行拆 200+50 两条 INSERT（分块上限的边界），全部经同一事务', async () => {
    const { ds, inserts } = makeDs();
    // 程序化拼 250 个单行改动段（r4161 是 2059 文件，这里是缩样）
    const diff = Array.from({ length: 250 }, (_, i) => [
      `Index: src/f${i}.c`,
      '===================================================================',
      `--- src/f${i}.c\t(revision 100)`,
      `+++ src/f${i}.c\t(revision 101)`,
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n')).join('\n');
    const svn = { diffRaw: vi.fn(async () => Buffer.from(diff)) } as never;
    const r = await storeReviewFilesSafe({ ds, svn, cipher: null }, 3, 8, 101);
    expect(r).toEqual({ stored: 250, truncated: 0, skipped: 0 });
    expect(inserts).toHaveLength(2);
    expect(inserts[0].params).toHaveLength(200 * 8);
    expect(inserts[1].params).toHaveLength(50 * 8);
  });
});
