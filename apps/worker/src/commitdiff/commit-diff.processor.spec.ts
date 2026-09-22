import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { processCommitDiff } from './commit-diff.processor';

/**
 * commit-diff processor 用例：fake ds / fake svn，不连真库。
 * 核心纪律：① 成功路径 upsert status=ok（path 归一为项目相对）+ 写审计；
 * ② 任何拉取失败落 error 行**不向上抛**（attempts=1，限流职责在 error 行冷却窗）。
 */

const SVN_URL = 'https://svn.example.com/svn/hi_dvr/trunk/NVR_APP';

/** svn diff 原文样例：仓库根锚定路径（与真实 changed_files 同形态），归一后应为 a.c */
const DIFF_TEXT = [
  'Index: /trunk/NVR_APP/a.c',
  '===================================================================',
  '--- /trunk/NVR_APP/a.c\t(rev 9)',
  '+++ /trunk/NVR_APP/a.c\t(rev 10)',
  '@@ -1,1 +1,2 @@',
  ' old',
  '+new',
  '',
].join('\n');

function makeDeps(diffRawImpl: () => Promise<Buffer>) {
  const sqls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[]) => {
      sqls.push({ sql, params });
      return [];
    }),
    getRepository: () => ({
      findOneBy: vi.fn(async () => ({
        id: 3, svnUrl: SVN_URL, credEnc: null, certEnc: null, hasCert: false, credUsernameMasked: null,
      })),
    }),
  } as unknown as DataSource;
  return { deps: { ds, svn: { diffRaw: vi.fn(diffRawImpl) }, cipher: null }, sqls };
}

const upsertsOf = (sqls: Array<{ sql: string; params: unknown[] }>) =>
  sqls.filter((s) => s.sql.includes('INSERT INTO commit_diffs'));
const auditsOf = (sqls: Array<{ sql: string; params: unknown[] }>) =>
  sqls.filter((s) => s.sql.includes('INSERT INTO sync_events'));

describe('processCommitDiff：历史页 diff 按需落库', () => {
  it('成功：upsert status=ok、files 已归一为项目相对路径、diffRaw 用 job 的 from/to、写 ok 审计', async () => {
    const { deps, sqls } = makeDeps(async () => Buffer.from(DIFF_TEXT, 'utf8'));
    await processCommitDiff(deps, { projectId: 3, kind: 'rev', fromRev: 9, toRev: 10 });
    expect(deps.svn.diffRaw).toHaveBeenCalledWith(SVN_URL, 9, 10, undefined);
    const up = upsertsOf(sqls);
    expect(up).toHaveLength(1);
    expect(up[0].params.slice(0, 4)).toEqual([3, 'rev', 9, 10]);
    expect(up[0].params[5]).toBe('ok');
    const files = JSON.parse(String(up[0].params[4])) as Array<{ path: string; additions: number }>;
    expect(files[0].path).toBe('a.c');   // /trunk/NVR_APP/a.c → 项目相对（与 browse/评审同口径）
    expect(files[0].additions).toBe(1);
    const audit = auditsOf(sqls).find((s) => String(s.params[3]).includes('commit-diff-stored'));
    expect(audit).toBeTruthy();
  });

  it('range（compare）载荷原样透传：from/to 落到 upsert 参数', async () => {
    const { deps, sqls } = makeDeps(async () => Buffer.from('', 'utf8'));
    await processCommitDiff(deps, { projectId: 3, kind: 'range', fromRev: 4, toRev: 9 });
    expect(upsertsOf(sqls)[0].params.slice(0, 4)).toEqual([3, 'range', 4, 9]);
  });

  it('svn 拉取失败：落 error 行（带原因）不抛错，写 error 审计——BullMQ attempts=1 不堆重试', async () => {
    const { deps, sqls } = makeDeps(async () => { throw new Error('E230001 连接失败'); });
    await expect(processCommitDiff(deps, { projectId: 3, kind: 'rev', fromRev: 9, toRev: 10 })).resolves.toBeUndefined();
    const up = upsertsOf(sqls);
    expect(up).toHaveLength(1);
    expect(up[0].params[5]).toBe('error');
    expect(String(up[0].params[6])).toContain('E230001');
    expect(auditsOf(sqls).some((s) => String(s.params[3]).includes('commit-diff-failed'))).toBe(true);
  });
});
