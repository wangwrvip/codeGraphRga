import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { DiffHunk } from '@kb/shared';
import { createDiffLoader } from './ai-review-worker.service';
import type { SvnClient } from '@kb/svn-client';

/**
 * createDiffLoader 的取数优先级（cached-first）：
 * 1. review_files 有行且无 skipped → 直接拼 DiffFile[]（不碰 svn）；
 * 2. 有 skipped（总预算截断）或无库存 → 回退 diffRaw+decodeDiffBuffer 实时拉取。
 * is_truncated 不触发回退（256KB ≫ 引擎 diff 预算）——截断行照样从缓存出。
 */

const SVN_URL = 'https://svn.example/repo/proj';
const PROJECT = { id: 3, svnUrl: SVN_URL, credEnc: null };

const hunk = (lines: string[]): DiffHunk => ({
  oldStart: 1, oldLines: lines.length, newStart: 1, newLines: lines.length,
  lines: lines.map((s) => ({ t: ' ' as const, s })),
});

function makeDs(reviewFiles: Array<Record<string, unknown>> | null) {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (/FROM review_files/i.test(sql)) {
      expect(params).toEqual([3, 101]);
      return reviewFiles ?? [];
    }
    throw new Error(`未脚本化的 SQL（测试夹具需要补一条分支）：${sql}`);
  });
  return {
    ds: {
      query,
      getRepository: () => ({ findOneBy: async () => PROJECT }),
    } as unknown as DataSource,
    query,
  };
}

describe('createDiffLoader：cached-first 取数', () => {
  it('库存命中且无 skipped：直接返回行数据，不碰 svn（省 17.5MB 级实时拉取）', async () => {
    const { ds } = makeDs([
      { path: 'a.c', additions: 3, deletions: 1, skipped: false, hunks: [hunk(['x'])] },
      // is_truncated 不在回退条件里：截断行（尾部 hunk 被丢）照样从缓存出
      { path: 'big.c', additions: 9, deletions: 9, skipped: false, hunks: [hunk(['y'])] },
    ]);
    const diffRaw = vi.fn(async () => Buffer.alloc(0));
    const load = createDiffLoader({ ds, svn: { diffRaw } as unknown as SvnClient, cipher: null });

    const files = await load(3, 101);

    expect(files).toEqual([
      { path: 'a.c', additions: 3, deletions: 1, hunks: [hunk(['x'])] },
      { path: 'big.c', additions: 9, deletions: 9, hunks: [hunk(['y'])] },
    ]);
    expect(diffRaw).not.toHaveBeenCalled();
  });

  it('任一行 skipped（总预算截断）：回退实时拉全量，保 AI 输入完整', async () => {
    const { ds } = makeDs([{ path: 'a.c', additions: 1, deletions: 0, skipped: true, hunks: [] }]);
    const diffRaw = vi.fn(async () =>
      Buffer.from(
        [
          'Index: libStore/b.c',
          '===================================================================',
          '--- libStore/b.c\t(revision 100)',
          '+++ libStore/b.c\t(revision 101)',
          '@@ -1 +1 @@',
          '-old',
          '+new',
        ].join('\n'),
      ),
    );
    const load = createDiffLoader({ ds, svn: { diffRaw } as unknown as SvnClient, cipher: null });

    const files = await load(3, 101);

    expect(diffRaw).toHaveBeenCalledWith(SVN_URL, 100, 101, undefined);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe('libStore/b.c'); // 已是项目相对（svn_url 尾段不在路径中 ⇒ 归一恒等）
    expect(files[0].hunks[0].lines).toContainEqual({ t: '+', s: 'new' });
  });

  it('无库存（老评审 / 落库失败）：回退实时拉取', async () => {
    const { ds } = makeDs(null);
    const diffRaw = vi.fn(async () => Buffer.alloc(0));
    const load = createDiffLoader({ ds, svn: { diffRaw } as unknown as SvnClient, cipher: null });

    const files = await load(3, 101);

    expect(diffRaw).toHaveBeenCalledTimes(1);
    expect(files).toEqual([]);
  });

  it('回退路径走 decodeDiffBuffer：GBK 坏字节密度文本能读出（与落库同源）', async () => {
    // 手工构造：utf8 解码必坏（0x80 孤立字节）的 buffer，确保走 GBK 分支的密度阈值
    const buf = Buffer.concat([
      Buffer.from('Index: lib/x.c\n===...\n@@ -1 +1 @@\n+'),
      // 「中文注释」的 GBK 字节 D6D0 CEC4 D7A2 CACD
      Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xd7, 0xa2, 0xca, 0xcd]),
      Buffer.from('\n'),
    ]);
    const { ds } = makeDs(null);
    const load = createDiffLoader({ ds, svn: { diffRaw: vi.fn(async () => buf) } as unknown as SvnClient, cipher: null });

    const files = await load(3, 101);
    const added = files[0]?.hunks[0]?.lines.find((l) => l.t === '+');
    expect(added?.s).toBe('中文注释');
  });
});
