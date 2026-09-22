import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { toProjectRelativePath, type PlatformConfig } from '@kb/shared';
import { queryAsOf, queryCommitsPage, queryMaxRevision, SvnUnreachableError, svnDiffParsed } from './history-core';
import type { ProjectRow } from './project';

/**
 * history-core.ts 提交历史核用例（T3，自 api HistoryService 抽取）：fake ds / fake svn，不连真库。
 * 剥离唯一化（§3，计划明文批准的唯一语义统一点）：svnDiffParsed 的仓库根/项目段剥离改调
 * @kb/shared 的 toProjectRelativePath——用例断言剥离结果与该函数语义一致。
 * 凭据纪律：一切失败一律 SvnUnreachableError，错误消息中文且不得携带凭据明文。
 */

const SVN_URL = 'https://svn.example.com/svn/trunk/NVR_APP';

function makeRow(over: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: 3,
    slug: 'fgv100',
    name: 'FGV100',
    svn_url: SVN_URL,
    product_slug: 'surveillance',
    status: 'ready',
    index_status: 'ready',
    cred_enc: null,
    cred_iv: null,
    cred_tag: null,
    has_cert: false,
    cert_enc: null,
    cert_iv: null,
    cert_tag: null,
    ...over,
  };
}

/** fake ds：query 记录入参、按返回值表逐次出队 */
function makeDs(returnses: unknown[][]) {
  const query = vi.fn(async () => returnses.shift() ?? []);
  return { ds: { query } as unknown as DataSource, query };
}

describe('svnDiffParsed：svn diff + 解析 + repoRoot 剥离（唯一化走 toProjectRelativePath）', () => {
  // svn_url 指向项目目录（…/NVR_APP）而 diff 的 Index 路径是仓库根锚定（trunk/NVR_APP/…）
  // 形态——剥离后应为项目相对路径。
  const diffText = [
    'Index: trunk/NVR_APP/libStore/StorePicMgr.c',
    '===================================================================',
    '--- trunk/NVR_APP/libStore/StorePicMgr.c\t(revision 100)',
    '+++ trunk/NVR_APP/libStore/StorePicMgr.c\t(revision 101)',
    '@@ -1,1 +1,1 @@',
    '-old',
    '+new',
    '',
  ].join('\n');

  it('Index 路径剥离为项目相对（与 toProjectRelativePath 语义一致），增删行数保留', async () => {
    const svn = { diff: vi.fn(async () => diffText) };
    const files = await svnDiffParsed({ svn, cfg: {} as PlatformConfig }, makeRow(), 100, 101);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe('libStore/StorePicMgr.c');
    expect(files[0].additions).toBe(1);
    expect(files[0].deletions).toBe(1);
    // 唯一化即改调 shared 的剥离函数：同输入同输出
    expect(toProjectRelativePath(SVN_URL, 'trunk/NVR_APP/libStore/StorePicMgr.c')).toBe('libStore/StorePicMgr.c');
  });

  it('svn 抛错 → SvnUnreachableError：消息中文且不含凭据明文', async () => {
    const svn = { diff: vi.fn(async () => { throw new Error('认证失败 password=SuperSecret123'); }) };
    const err = await svnDiffParsed({ svn, cfg: {} as PlatformConfig }, makeRow(), 1, 2).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SvnUnreachableError);
    expect((err as Error).message).toBe('svn 不可达');
    expect((err as Error).message).not.toContain('SuperSecret123');
  });

  it('有密文但主密钥缺失（凭据不可用）→ SvnUnreachableError，且不发起 svn.diff（api 503 语义）', async () => {
    const svn = { diff: vi.fn(async () => '') };
    await expect(
      svnDiffParsed({ svn, cfg: {} as PlatformConfig }, makeRow({ cred_enc: 'enc', cred_iv: 'iv', cred_tag: 'tag' }), 1, 2),
    ).rejects.toThrow(SvnUnreachableError);
    expect(svn.diff).not.toHaveBeenCalled();
  });
});

describe('queryMaxRevision：缓存表 max(revision)（QA 缓存键的 maxRev，§5.5）', () => {
  it('有行 → number；空表（m=null）→ null', async () => {
    const { ds, query } = makeDs([[{ m: 4156 }]]);
    expect(await queryMaxRevision(ds, 3)).toBe(4156);
    expect(query).toHaveBeenCalledWith('SELECT max(revision) AS m FROM commits WHERE project_id = $1', [3]);
    const empty = makeDs([[{ m: null }]]);
    expect(await queryMaxRevision(empty.ds, 3)).toBeNull();
  });
});

describe('queryCommitsPage：commits 纯 SQL（自 history.service 逐字搬移）', () => {
  it('全过滤条件参数化进 WHERE、分页 OFFSET/LIMIT、行映射为 CommitRowCore', async () => {
    const { ds, query } = makeDs([
      [{ n: 1 }],
      [{ revision: 2, author: 'alice', commit_date: '2026-09-20T00:00:00.000Z', message: 'r2 修改', changed_count: 1 }],
    ]);
    const r = await queryCommitsPage(ds, 3, { author: 'alice', from: '2026-09-01', to: '2026-09-30', q: '修改', page: 2, pageSize: 50 });
    expect(r.total).toBe(1);
    expect(r.items).toEqual([
      { revision: 2, author: 'alice', commitDate: '2026-09-20T00:00:00.000Z', message: 'r2 修改', changedCount: 1 },
    ]);
    const pageSql = query.mock.calls[1][0] as string;
    expect(pageSql).toContain('author = $2');
    expect(pageSql).toContain('commit_date >= $3::timestamptz');
    expect(pageSql).toContain('commit_date <= $4::timestamptz');
    expect(pageSql).toContain('message ILIKE $5');
    expect(pageSql).toContain('OFFSET $6 LIMIT $7');
    expect(query.mock.calls[1][1]).toEqual([3, 'alice', '2026-09-01 00:00:00', '2026-09-30 23:59:59', '%修改%', 50, 50]);
  });

  it('path 过滤走 changed_files 后缀反查（单文件历史）：EXISTS + right 后缀相等、路径参数原样传入', async () => {
    const { ds, query } = makeDs([
      [{ n: 2 }],
      [{ revision: 9, author: 'bob', commit_date: '2026-09-21T00:00:00.000Z', message: 'r9', changed_count: 1 }],
    ]);
    const r = await queryCommitsPage(ds, 3, { path: 'nvram_redis/a.c', page: 1, pageSize: 50 });
    expect(r.total).toBe(2);
    const pageSql = query.mock.calls[1][0] as string;
    // 形态断言：EXISTS 展开 changed_files，right() 后缀比较而不是 LIKE（路径里的 %/_ 不能当通配符）
    expect(pageSql).toContain('EXISTS (SELECT 1 FROM jsonb_array_elements_text(changed_files)');
    expect(pageSql).toContain('right(e, length($2) + 1)');
    expect(pageSql).toContain(`'/' || $2`);
    expect(pageSql).toContain('e = $2');
    expect(pageSql).not.toContain('LIKE');
    expect(query.mock.calls[1][1]).toEqual([3, 'nvram_redis/a.c', 0, 50]);
  });
});

describe('queryAsOf：最近一次 svn 同步成功时间（列表 asOf）', () => {
  it('有事件 → ISO 字符串；无事件（t=null）→ null', async () => {
    const { ds, query } = makeDs([[{ t: '2026-09-19T10:00:00.000Z' }]]);
    expect(await queryAsOf(ds, 3)).toBe('2026-09-19T10:00:00.000Z');
    expect(query).toHaveBeenCalledWith(
      "SELECT max(created_at) AS t FROM sync_events WHERE project_id = $1 AND kind = 'svn' AND status = 'ok'",
      [3],
    );
    const none = makeDs([[{ t: null }]]);
    expect(await queryAsOf(none.ds, 3)).toBeNull();
  });
});
