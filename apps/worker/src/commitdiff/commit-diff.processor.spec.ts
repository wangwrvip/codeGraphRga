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
    expect(up[0].params[6]).toBe('ok');
    const files = JSON.parse(String(up[0].params[5])) as Array<{ path: string; additions: number }>;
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
    expect(up[0].params[6]).toBe('error');
    expect(String(up[0].params[7])).toContain('E230001');
    expect(auditsOf(sqls).some((s) => String(s.params[3]).includes('commit-diff-failed'))).toBe(true);
  });
});

/**
 * 子路径级拉取（单文件/子目录历史的「查看 diff」）：大修订（几千文件）下整修订拉取必超时，
 * path 载荷只对 `${svnUrl}/${path}` 子树做 diff。三条实测纪律（2026-09-22 fgv100）：
 * ① diffRaw 收到的 url 是拼好的子树 URL；② 子树 diff 的 Index 是子树锚定相对
 * （`x.h` 而非 `sub/x.h`），归一必须补回前缀（否则响应面精确过滤对不上）；③ 落库行
 * 的 path 列记该子路径（与整修订行 '' 互不覆盖）。
 */
describe('processCommitDiff：子路径级拉取（path 载荷）', () => {
  /** 子树 diff 原文样例：Index 是子树锚定相对（实测形态），归一后应为 app_config/x.c */
  const SUBTREE_DIFF = [
    'Index: x.c',
    '===================================================================',
    '--- x.c\t(rev 9)',
    '+++ x.c\t(rev 10)',
    '@@ -1,1 +1,2 @@',
    ' old',
    '+new',
    '',
  ].join('\n');

  it('path 载荷：diffRaw 用拼好的子树 URL，files 补回子路径前缀，upsert 的 path 列记子路径', async () => {
    const { deps, sqls } = makeDeps(async () => Buffer.from(SUBTREE_DIFF, 'utf8'));
    await processCommitDiff(deps, { projectId: 3, kind: 'rev', fromRev: 9, toRev: 10, path: 'app_config' });
    expect(deps.svn.diffRaw).toHaveBeenCalledWith(`${SVN_URL}/app_config`, 9, 10, undefined);
    const up = upsertsOf(sqls)[0];
    expect(up.params[4]).toBe('app_config');
    const files = JSON.parse(String(up.params[5])) as Array<{ path: string }>;
    expect(files[0].path).toBe('app_config/x.c');
    expect(String(auditsOf(sqls).find((s) => String(s.params[3]).includes('commit-diff-stored'))?.params[3])).toContain('"path":"app_config"');
  });

  it('无 path 载荷（整修订，老载荷逐字兼容）：落库 path 列为空串、URL 不拼子路径', async () => {
    const { deps, sqls } = makeDeps(async () => Buffer.from(DIFF_TEXT, 'utf8'));
    await processCommitDiff(deps, { projectId: 3, kind: 'rev', fromRev: 9, toRev: 10 });
    expect(deps.svn.diffRaw).toHaveBeenCalledWith(SVN_URL, 9, 10, undefined);
    expect(upsertsOf(sqls)[0].params[4]).toBe('');
  });

  it('path 首尾斜杠容忍（入参 `/app_config/` 与 `app_config` 同键落库）', async () => {
    const { deps, sqls } = makeDeps(async () => Buffer.from(SUBTREE_DIFF, 'utf8'));
    await processCommitDiff(deps, { projectId: 3, kind: 'rev', fromRev: 9, toRev: 10, path: '/app_config/' });
    expect(deps.svn.diffRaw).toHaveBeenCalledWith(`${SVN_URL}/app_config`, 9, 10, undefined);
    expect(upsertsOf(sqls)[0].params[4]).toBe('app_config');
  });

  it('子树拉取失败：error 行也带 path 列（与整修订行的失败互不挤占，各自独立冷却）', async () => {
    const { deps, sqls } = makeDeps(async () => { throw new Error('E175013 超时'); });
    await expect(processCommitDiff(deps, { projectId: 3, kind: 'rev', fromRev: 9, toRev: 10, path: 'app_config' })).resolves.toBeUndefined();
    const up = upsertsOf(sqls)[0];
    expect(up.params[4]).toBe('app_config');
    expect(up.params[6]).toBe('error');
  });
});
