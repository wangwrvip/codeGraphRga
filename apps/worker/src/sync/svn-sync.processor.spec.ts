import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import type { ProjectEntity } from '@kb/db';
import { SvnError } from '@kb/svn-client';
import { SvnSyncProcessor } from './svn-sync.processor';

const events: Array<{ kind: string; status: string; detail: string }> = [];
const projectUpdates: Array<Record<string, unknown>> = [];
const indexWrites: Array<{ sql: string; params: unknown[] }> = [];
const commitWrites: Array<{ sql: string; params: unknown[] }> = [];

const fakeProject = (over: Partial<ProjectEntity> = {}): ProjectEntity => ({
  id: 7, productId: 1, slug: 'p1', name: 'P1', svnUrl: 'https://svn.example/repo',
  credEnc: null, credIv: null, credTag: null, credUsernameMasked: null,
  hasCert: false, certEnc: null, certIv: null, certTag: null,
  lastSyncedRev: 100, status: 'creating', indexStatus: 'pending', errorMsg: null, indexDirty: false,
  createdAt: new Date(), updatedAt: new Date(), ...over,
} as ProjectEntity);

const cipher = {
  encrypt: vi.fn(),
  decrypt: vi.fn((t: { enc: string }) => JSON.stringify({ username: 'u7', password: 'pw7' })),
};

const svn = {
  // info：远端 URL 的 Revision 即「仓库 youngest」（与路径级 Last Changed Rev 不是一回事），
  // 管道用它判定 `svn log -r {last+1}:HEAD` 的区间是否合法；默认给一个比 fromRev 大的值，
  // 让「有区间」的既有用例走原来的 log 分支。
  info: vi.fn(async () => ({ url: 'https://svn.example/repo', revision: 110 })),
  checkout: vi.fn(async () => undefined), update: vi.fn(async () => ({ output: 'At revision 105.' })),
  cleanup: vi.fn(async () => undefined),
  log: vi.fn(async () => [
    { revision: 101, author: 'a', date: '2026-01-01T00:00:00Z', message: 'm1', changedFiles: ['/x.c'] },
    { revision: 105, author: 'b', date: '2026-01-02T00:00:00Z', message: 'm2', changedFiles: [] },
  ]),
  diff: vi.fn(),
};

const cg = () => ({
  status: vi.fn(async () => ({ ok: true, exists: true })),
  init: vi.fn(), indexAll: vi.fn(), sync: vi.fn(async () => undefined),
});

/** 已建好索引的工作副本根目录（index_status=ready 的快速路径要求 .codegraph/codegraph.db 存在） */
function readyRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'kb-sync-'));
  mkdirSync(join(root, 'surveillance', 'p1', '.codegraph'), { recursive: true });
  writeFileSync(join(root, 'surveillance', 'p1', '.codegraph', 'codegraph.db'), 'x');
  return root;
}

/** 队列路径执行权闸门用的 QueryRunner fake：默认拿得到咨询锁，lockOk=false 模拟在途同步持锁 */
function makeRunner(lockOk: boolean) {
  return {
    connect: vi.fn(async () => undefined),
    query: vi.fn(async (sql: string) => {
      if (sql.includes('pg_try_advisory_lock')) return [{ ok: lockOk }];
      if (sql.includes('pg_advisory_unlock')) return [{ ok: true }];
      return [];
    }),
    release: vi.fn(async () => undefined),
  };
}
let lastRunner: ReturnType<typeof makeRunner> | null = null;

function makeDs(project: ProjectEntity, lockOk = true, indexFails = false): DataSource {
  const repo = {
    findOneByOrFail: vi.fn(async () => project),
    update: vi.fn(async (_id: number, patch: Record<string, unknown>) => { projectUpdates.push(patch); }),
  };
  lastRunner = makeRunner(lockOk);
  return {
    getRepository: vi.fn(() => repo),
    createQueryRunner: vi.fn(() => lastRunner),
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('INSERT INTO sync_events')) {
        const [projectId, kind, status, detail] = params as [number, string, string, string];
        expect(projectId).toBe(7);
        events.push({ kind, status, detail });
        return [];
      }
      if (sql.startsWith('INSERT INTO commits')) {
        commitWrites.push({ sql, params: params ?? [] });
        return [];
      }
      if (sql.startsWith('INSERT INTO file_last_commits')) {
        if (indexFails) throw new Error('index write boom');
        indexWrites.push({ sql, params: params ?? [] });
        return [];
      }
      if (sql.startsWith('SELECT slug FROM products')) return [{ slug: 'surveillance' }];
      return [];
    }),
  } as unknown as DataSource;
}

const job = (data: Record<string, unknown> = { projectId: 7, mode: 'auto' }) =>
  ({ id: 'project:7:sync', data, attemptsMade: 1 } as unknown as Job);

describe('SvnSyncProcessor 管道（mock svn/cipher/DB repo）', () => {
  beforeEach(() => {
    events.length = 0; projectUpdates.length = 0; indexWrites.length = 0; commitWrites.length = 0; lastRunner = null;
    vi.clearAllMocks();
  });

  it('匿名项目：跳过 cred 审计，svn 无凭据调用', async () => {
    const p = new SvnSyncProcessor(makeDs(fakeProject()), null, svn as never, cg() as never, '/repo/products', () => true);
    await p.process(job());
    expect(events.filter((e) => e.kind === 'cred')).toHaveLength(0);
    expect(svn.update).toHaveBeenCalledWith('/repo/products/surveillance/p1', undefined);
  });

  it('有密文项目：解密 → cred 审计（不落明文）→ svn 带凭据', async () => {
    const project = fakeProject({ credEnc: 'ZQ==', credIv: 'aXY=', credTag: 'dGFn=', credUsernameMasked: 'u***' });
    const p = new SvnSyncProcessor(makeDs(project), cipher, svn as never, cg() as never, '/repo/products', () => true);
    await p.process(job());
    expect(cipher.decrypt).toHaveBeenCalledWith({ enc: 'ZQ==', iv: 'aXY=', tag: 'dGFn=' });
    const cred = events.find((e) => e.kind === 'cred');
    expect(cred?.status).toBe('ok');
    expect(cred?.detail).not.toContain('pw7');
    expect(svn.update).toHaveBeenCalledWith('/repo/products/surveillance/p1', {
      username: 'u7', password: 'pw7',
    });
  });

  it('svn 步骤抛错 → 错误上抛（交 BullMQ 重试），审计 error 且不含密码', async () => {
    svn.update.mockRejectedValueOnce(Object.assign(new Error('boom'), { stderr: 'svn: E170001: Password incorrect' }));
    const project = fakeProject({ credEnc: 'ZQ==', credIv: 'aXY=', credTag: 'dGFn=' });
    const p = new SvnSyncProcessor(makeDs(project), cipher, svn as never, cg() as never, '/repo/products', () => true);
    await expect(p.process(job())).rejects.toThrow(/boom|Password incorrect/);
    const svnErr = events.find((e) => e.kind === 'svn' && e.status === 'error');
    expect(svnErr).toBeTruthy();
    expect(svnErr?.detail).not.toContain('pw7');
  });

  it('无既有工作副本 → checkout 而非 update', async () => {
    const p = new SvnSyncProcessor(makeDs(fakeProject({ lastSyncedRev: null })), null, svn as never, cg() as never, '/repo/products', () => false);
    await p.process(job());
    expect(svn.checkout).toHaveBeenCalledWith('https://svn.example/repo', '/repo/products/surveillance/p1', undefined);
    expect(svn.update).not.toHaveBeenCalled();
  });

  // —— 缺陷 E：常规轮不得每轮跑 codegraph status
  //    `status -j` 会扫描整个工作副本算 pendingChanges：fgv100（3k 文件）实测 6s，
  //    fg100（216k 文件 / 16G）远超 status() 的 60s 超时 → 超时被当成「索引不健康」
  //    → 每轮全量重建（实测 24.6 分钟一轮，且下一轮再来一次），形成 24 分钟死循环。
  //    `index_status=ready` 是「本管道上一次完整建索引成功」的既成事实，db 文件在即可信。
  it('index_status=ready 且索引 db 存在 → 不跑 codegraph status，直接跳过（防 60s 超时把健康索引判死）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-sync-'));
    mkdirSync(join(root, 'surveillance', 'p1', '.codegraph'), { recursive: true });
    writeFileSync(join(root, 'surveillance', 'p1', '.codegraph', 'codegraph.db'), 'x');
    const cgmock = cg();
    const p = new SvnSyncProcessor(
      makeDs(fakeProject({ indexStatus: 'ready' })), null, svn as never, cgmock as never, root, () => true,
    );

    await p.process(job());

    expect(cgmock.status).not.toHaveBeenCalled();
    expect(cgmock.indexAll).not.toHaveBeenCalled();
    expect(events.some((e) => e.kind === 'index' && e.status === 'info' && e.detail.includes('skip-healthy'))).toBe(true);
  });

  it('index_status=ready 但索引 db 缺失 → 回落 status 检查（接管/重建路径不变）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-sync-'));
    mkdirSync(join(root, 'surveillance', 'p1'), { recursive: true }); // 无 .codegraph/
    const cgmock = cg();
    const p = new SvnSyncProcessor(
      makeDs(fakeProject({ indexStatus: 'ready' })), null, svn as never, cgmock as never, root, () => true,
    );

    await p.process(job());

    expect(cgmock.status).toHaveBeenCalledTimes(1);
  });

  it('index_status 非 ready（pending/error）→ 仍走 status 健康检查（首次接管路径）', async () => {
    const cgmock = cg();
    const p = new SvnSyncProcessor(
      makeDs(fakeProject({ indexStatus: 'error' })), null, svn as never, cgmock as never, '/repo/products', () => true,
    );

    await p.process(job());

    expect(cgmock.status).toHaveBeenCalledTimes(1);
    expect(cgmock.indexAll).not.toHaveBeenCalled(); // status.ok=true → 接管
  });

  // —— 增量索引（codegraph sync）：svn 输出闸门 + index_dirty
  //    `codegraph sync` 按文件内容对比增量更新（实测 fgv100 1.06s / fg100 216k 文件 18.63s；
  //    持写者锁期间在线查询仍正常）。常规轮只在 svn update 真的改了工作副本时才跑。
  //    index_dirty 是「欠一次 sync」的持久标记：sync 失败**不能**置 index_status=error
  //    （那会让下一轮回落到 status 探测，fg100 60s 超时后又触发全量重建），只能留着 dirty 下轮补。
  it('svn 报告有变更 → 调 codegraph sync（不跑 status/indexAll），成功后清 index_dirty', async () => {
    (svn.update as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      output: "Updating '.':\nU    src/a.c\nUpdated to revision 106.\n",
    });
    const cgmock = cg();
    const p = new SvnSyncProcessor(
      makeDs(fakeProject({ indexStatus: 'ready' })), null, svn as never, cgmock as never, readyRoot(), () => true,
    );

    await p.process(job());

    expect(cgmock.sync).toHaveBeenCalledTimes(1);
    expect(cgmock.status).not.toHaveBeenCalled();
    expect(cgmock.indexAll).not.toHaveBeenCalled();
    expect(projectUpdates.some((u) => u.indexDirty === true)).toBe(true);   // 先落地：sync 失败也不丢
    expect(projectUpdates.some((u) => u.indexDirty === false)).toBe(true);  // sync 成功后清零
    expect(events.some((e) => e.kind === 'index' && e.status === 'ok' && e.detail.includes('"sync"'))).toBe(true);
  });

  it('svn 无变更且 index_dirty=false → skip-healthy，不调 sync（空闲轮零成本）', async () => {
    const cgmock = cg();
    const p = new SvnSyncProcessor(
      makeDs(fakeProject({ indexStatus: 'ready' })), null, svn as never, cgmock as never, readyRoot(), () => true,
    );

    await p.process(job());

    expect(cgmock.sync).not.toHaveBeenCalled();
    expect(cgmock.status).not.toHaveBeenCalled();
  });

  it('index_dirty=true（上轮 sync 失败遗留）→ 本轮无变更也补 sync', async () => {
    const cgmock = cg();
    const p = new SvnSyncProcessor(
      makeDs(fakeProject({ indexStatus: 'ready', indexDirty: true })), null, svn as never, cgmock as never, readyRoot(), () => true,
    );

    await p.process(job());

    expect(cgmock.sync).toHaveBeenCalledTimes(1);
    expect(cgmock.indexAll).not.toHaveBeenCalled(); // 不因 dirty 退化成全量重建
  });

  it('sync 失败 → 不抛、不置 index_status=error、不清 dirty（下一轮自动重试）', async () => {
    const cgmock = cg();
    cgmock.sync.mockRejectedValueOnce(new Error('CodeGraph database is locked by another process (PID 4361)'));
    (svn.update as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      output: "Updating '.':\nU    src/a.c\nUpdated to revision 106.\n",
    });
    const p = new SvnSyncProcessor(
      makeDs(fakeProject({ indexStatus: 'ready' })), null, svn as never, cgmock as never, readyRoot(), () => true,
    );

    await expect(p.process(job())).resolves.toBeUndefined();

    expect(projectUpdates.some((u) => u.indexStatus === 'error')).toBe(false);
    expect(projectUpdates.filter((u) => u.indexDirty === false)).toHaveLength(0);
    expect(events.some((e) => e.kind === 'index' && e.status === 'error' && e.detail.includes('sync'))).toBe(true);
  });

  it('全量 build 成功 → index_dirty 一并清零（重建后不再欠 sync）', async () => {
    const cgmock = cg();
    cgmock.status.mockResolvedValueOnce({ ok: false, exists: false });
    const p = new SvnSyncProcessor(
      makeDs(fakeProject({ indexStatus: 'error', indexDirty: true })), null, svn as never, cgmock as never, '/repo/products', () => true,
    );

    await p.process(job());

    expect(cgmock.indexAll).toHaveBeenCalled();
    expect(projectUpdates.some((u) => u.indexStatus === 'ready' && u.indexDirty === false)).toBe(true);
  });

  it('commits upsert 后推进 last_synced_rev=105 且状态 ready', async () => {
    const ds = makeDs(fakeProject());
    const p = new SvnSyncProcessor(ds, null, svn as never, cg() as never, '/repo/products', () => true);
    await p.process(job());
    const repo = (ds.getRepository as unknown as ReturnType<typeof vi.fn>)();
    expect(repo.update).toHaveBeenCalledWith(7, expect.objectContaining({ lastSyncedRev: 105, status: 'ready' }));
  });

  it('游标已追平（fromRev 越过仓库 youngest）→ 不调用 svn log、不写 commits，状态 ready 且游标不动', async () => {
    // `svn log -r N:HEAD` 在 N > HEAD 时不是空结果而是报错（E160006 No such revision N）：
    // 项目路径最新 == 仓库 HEAD（专属仓库的常态、svnadmin 临时仓库必现）时，
    // 空闲轮会因此整轮抛错 —— 轮询的稳态就是空闲轮，所以这是个必现缺陷。
    const ds = makeDs(fakeProject({ lastSyncedRev: 105 }));
    (svn.info as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ url: 'https://svn.example/repo', revision: 105 });
    const p = new SvnSyncProcessor(ds, null, svn as never, cg() as never, '/repo/products', () => true);

    await expect(p.process(job())).resolves.toBeUndefined();

    expect(svn.log).not.toHaveBeenCalled();
    const calls = (ds.query as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.filter((call) => String(call[0]).startsWith('INSERT INTO commits'))).toHaveLength(0);
    const repo = (ds.getRepository as unknown as ReturnType<typeof vi.fn>)();
    expect(repo.update).toHaveBeenCalledWith(7, { status: 'ready' });
    expect(projectUpdates.some((u) => 'lastSyncedRev' in u)).toBe(false);
  });

  it('游标越过仓库 youngest（仓库回滚 / svn_url 改指旧库）→ 抛错，不得静默空转', async () => {
    // 只跳过「追平」而不区分「越过」，会把游标 > 远端这把真故障静默化：
    // entries=[] → status=ready、无错误审计、游标不推进 → 项目再也同步不到 commits，界面却一切正常。
    const ds = makeDs(fakeProject({ lastSyncedRev: 105 }));
    (svn.info as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ url: 'https://svn.example/repo', revision: 104 });
    const p = new SvnSyncProcessor(ds, null, svn as never, cg() as never, '/repo/products', () => true);

    await expect(p.process(job())).rejects.toThrow(/越过/);
    expect(svn.log).not.toHaveBeenCalled();
  });

  it('info 解析不到 Revision（回落 0）而游标非 0 → 同样抛错（不把 commits 管道永久静默化）', async () => {
    const ds = makeDs(fakeProject({ lastSyncedRev: 105 }));
    (svn.info as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ url: 'https://svn.example/repo', revision: 0 });
    const p = new SvnSyncProcessor(ds, null, svn as never, cg() as never, '/repo/products', () => true);

    await expect(p.process(job())).rejects.toThrow(/越过/);
    expect(svn.log).not.toHaveBeenCalled();
  });

  // —— 执行权闸门（pg 会话级咨询锁）：watch 首同步 checkout 可能长跑（大仓库 >10 分钟），
  //    期间队列路径（管理端 sync/import、历史页回源）不得对同一工作副本并发跑 svn
  //    （2026-10-16 项目 9 fg100 的 E155037 事故根因）——
  it('队列路径：咨询锁被在途同步占用 → 跳过本轮，不跑 svn、不动项目状态，审计 lock-busy，连接照常归还', async () => {
    const p = new SvnSyncProcessor(makeDs(fakeProject(), false), null, svn as never, cg() as never, '/repo/products', () => true);
    await expect(p.process(job())).resolves.toBeUndefined();
    expect(svn.update).not.toHaveBeenCalled();
    expect(projectUpdates).toHaveLength(0); // 终态归在途那轮
    expect(lastRunner?.release).toHaveBeenCalled();
    expect(lastRunner?.query).not.toHaveBeenCalledWith(expect.stringContaining('pg_advisory_unlock'), expect.anything());
    expect(events.some((e) => e.kind === 'svn' && e.status === 'info' && e.detail.includes('lock-busy'))).toBe(true);
  });

  it('队列路径：拿到锁 → 执行本轮，结束后同会话解锁并归还连接', async () => {
    const p = new SvnSyncProcessor(makeDs(fakeProject()), null, svn as never, cg() as never, '/repo/products', () => true);
    await p.process(job());
    expect(svn.update).toHaveBeenCalledTimes(1);
    expect(lastRunner?.query).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_unlock'), expect.anything());
    expect(lastRunner?.release).toHaveBeenCalled();
  });

  it('watch 持锁直调（holdsProjectLock）：不自抢锁（同进程另一条连接抢同一把锁必失败），直接执行', async () => {
    const ds = makeDs(fakeProject());
    const p = new SvnSyncProcessor(ds, null, svn as never, cg() as never, '/repo/products', () => true);
    await p.process(job(), { holdsProjectLock: true });
    expect(svn.update).toHaveBeenCalledTimes(1);
    expect((ds.createQueryRunner as unknown as ReturnType<typeof vi.fn>)).toBeTruthy();
    expect(ds.createQueryRunner).not.toHaveBeenCalled();
  });

  it('update 撞工作副本残锁（E155037）→ svn cleanup 后重试一次成功（自愈，不终态失败）', async () => {
    svn.update.mockRejectedValueOnce(new SvnError(
      'locked',
      "svn 命令失败（locked，exit=1）：svn: E155037: Previous operation has not finished",
      "svn: E155037: Previous operation has not finished; run 'cleanup' if it was interrupted",
      'svn update /wc',
    ));
    const p = new SvnSyncProcessor(makeDs(fakeProject()), null, svn as never, cg() as never, '/repo/products', () => true);
    await expect(p.process(job())).resolves.toBeUndefined();
    expect(svn.cleanup).toHaveBeenCalledWith('/repo/products/surveillance/p1');
    expect(svn.update).toHaveBeenCalledTimes(2);
    expect(events.some((e) => e.kind === 'svn' && e.status === 'info' && e.detail.includes('wc-cleanup'))).toBe(true);
  });

  it('cleanup 后重试仍失败 → 原样上抛交 BullMQ 重试，写 error 审计', async () => {
    const locked = new SvnError(
      'locked',
      'svn 命令失败（locked，exit=1）：svn: E155037: Previous operation has not finished',
      'svn: E155037: Previous operation has not finished',
      'svn update /wc',
    );
    svn.update.mockRejectedValueOnce(locked).mockRejectedValueOnce(locked);
    const p = new SvnSyncProcessor(makeDs(fakeProject()), null, svn as never, cg() as never, '/repo/products', () => true);
    await expect(p.process(job())).rejects.toThrow(/E155037/);
    expect(svn.cleanup).toHaveBeenCalledTimes(1);
    expect(svn.update).toHaveBeenCalledTimes(2);
    expect(events.some((e) => e.kind === 'svn' && e.status === 'error')).toBe(true);
  });

  // —— 最后提交索引（file_last_commits）：随 commits 一并写入，失败不阻断同步
  it('commits 写入后按 commit 写索引：项目外路径丢弃、祖先目录展开、每个 commit 一条 SQL', async () => {
    (svn.info as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      url: 'https://svn.example/repo', revision: 110, repositoryRoot: 'https://svn.example',
    });
    (svn.log as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { revision: 101, author: 'a', date: '2026-01-01T00:00:00Z', message: 'm1',
        changedFiles: ['/repo/src/a.c', '/other/b.c'] },
      { revision: 105, author: 'b', date: '2026-01-02T00:00:00Z', message: 'm2',
        changedFiles: ['/repo/src'] },
    ]);
    const p = new SvnSyncProcessor(makeDs(fakeProject()), null, svn as never, cg() as never, '/repo/products', () => true);

    await p.process(job());

    expect(indexWrites).toHaveLength(2);
    expect(indexWrites[0].params).toEqual([7, 101, ['src', 'src/a.c']]);
    expect(indexWrites[1].params).toEqual([7, 105, ['src']]);
    expect(indexWrites[0].sql).toContain('WHERE file_last_commits.revision < EXCLUDED.revision');
    expect(indexWrites[0].sql).toContain('unnest($3::text[])');
  });

  it('索引写入失败：同步仍成功、commits 照常写入、游标照常推进、审计 phase=file-revisions-index', async () => {
    // 本用例自带 info/log mock：不依赖前一条用例的残留实现（vitest 2.1.9 的
    // vi.clearAllMocks() 不清实现体与 mockResolvedValueOnce 队列，依赖泄漏会变成隐式耦合）。
    (svn.info as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      url: 'https://svn.example/repo', revision: 110, repositoryRoot: 'https://svn.example',
    });
    (svn.log as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { revision: 101, author: 'a', date: '2026-01-01T00:00:00Z', message: 'm1', changedFiles: ['/repo/x.c'] },
      { revision: 105, author: 'b', date: '2026-01-02T00:00:00Z', message: 'm2', changedFiles: ['/repo/y.c'] },
    ]);
    const p = new SvnSyncProcessor(
      makeDs(fakeProject(), true, true), null, svn as never, cg() as never, '/repo/products', () => true,
    );

    await expect(p.process(job())).resolves.toBeUndefined();

    // 失败隔离的另一半：索引写失败**不得**牵连 commits 落库与游标推进
    expect(commitWrites).toHaveLength(2);
    expect(commitWrites.map((w) => (w.params as unknown[])[1])).toEqual([101, 105]);
    expect(projectUpdates.some((u) => u.lastSyncedRev === 105)).toBe(true);
    expect(events.some((e) => e.kind === 'svn' && e.status === 'error'
      && e.detail.includes('file-revisions-index'))).toBe(true);
    expect(projectUpdates.some((u) => u.status === 'ready')).toBe(true);
  });

  it('changedFiles 归一后为空（项目外路径全部被丢弃）→ 该 commit 不发明语句（索引写入次数不增）', async () => {
    (svn.info as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      url: 'https://svn.example/repo', revision: 110, repositoryRoot: 'https://svn.example',
    });
    (svn.log as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { revision: 106, author: 'c', date: '2026-01-03T00:00:00Z', message: 'm3', changedFiles: ['/other/x.c'] },
    ]);
    const p = new SvnSyncProcessor(makeDs(fakeProject()), null, svn as never, cg() as never, '/repo/products', () => true);

    await p.process(job());

    expect(indexWrites).toHaveLength(0);
  });
});

/**
 * 实时同步的 `/trunk/` 回退（design 第 9.5 节 / tasks 1.1c）：
 * **实时轮次默认不提供 `knownPaths`** —— 判据是「路径是否存在于项目工作副本」，
 * 而每个同步轮次递归 readdir 一个大工作副本成本高（fg100 实测 ≈492ms、堆 ~39MB）。
 * → 实时轮次不收 `/trunk/` 路径，**留给启动期回填补齐**（回填有全量视野 + 工作副本）。
 */
describe('SvnSyncProcessor：实时轮次不收 /trunk/ 路径（留给回填补齐）', () => {
  // 项目 id 保持 7：makeDs 的 sync_events 断言写死了 projectId=7
  const fg100Project = (): ProjectEntity => fakeProject({
    slug: 'fg100', svnUrl: 'https://svn.example/ramips_dd_app/branches_mt7620',
  });

  // 本 describe 的共享数组清理：上面那个 describe 的 beforeEach 只覆盖它自己
  beforeEach(() => {
    events.length = 0; projectUpdates.length = 0; indexWrites.length = 0; commitWrites.length = 0;
  });

  const mockFg100Svn = (changedFiles: string[]) => {
    (svn.info as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      url: 'https://svn.example/ramips_dd_app/branches_mt7620', revision: 110,
      repositoryRoot: 'https://svn.example/ramips_dd_app',
    });
    (svn.log as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { revision: 101, author: 'a', date: '2026-01-01T00:00:00Z', message: 'm1', changedFiles },
    ]);
  };

  it('实时轮次不读工作副本、不查提交史：/trunk/ 路径本轮不收（精确命中的照常收）', async () => {
    mockFg100Svn([
      '/trunk/src/led/sys/Usage.txt',          // /trunk/ 路径 → 本轮不收
      '/branches_mt7620/src/led/sys/Usage.txt', // 精确命中 → 收
    ]);
    const ds = makeDs(fg100Project());

    const p = new SvnSyncProcessor(ds, null, svn as never, cg() as never, '/repo/products', () => true);
    const workingCopySpy = vi.spyOn(p, 'workingCopyOf');
    await p.process(job());

    // 索引里只有精确命中的那条（及其祖先），/trunk/ 的那条不进索引
    const paths = indexWrites[0].params[2] as string[];
    expect(paths).toContain('src/led/sys/Usage.txt');
    expect(paths).toContain('src');
    expect(indexWrites).toHaveLength(1);

    // 既不查提交史（jsonb_array_elements_text），也不读工作副本
    expect(workingCopySpy).not.toHaveBeenCalled();
    const calls = (ds.query as unknown as { mock: { calls: Array<[string]> } }).mock.calls;
    expect(calls.some(([sql]) => String(sql).includes('jsonb_array_elements_text'))).toBe(false);
  });

  it('首同步（游标为空）收入工作副本路径：/trunk/ 祖先路径直接进索引（不留缺口）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-sync-fg100-'));
    try {
      mkdirSync(join(root, 'surveillance', 'fg100', 'src', 'led', 'sys'), { recursive: true });
      writeFileSync(join(root, 'surveillance', 'fg100', 'src', 'led', 'sys', 'Usage.txt'), 'x');
      mockFg100Svn(['/trunk/src/led/sys/Usage.txt', '/branches_mt7620/src/other.c']);

      const p = new SvnSyncProcessor(
        makeDs({ ...fg100Project(), lastSyncedRev: null }),
        null, svn as never, cg() as never, root, () => true,
      );
      await p.process(job());

      const paths = indexWrites[0].params[2] as string[];
      expect(paths).toContain('src/led/sys/Usage.txt');
      expect(paths).toContain('src/other.c');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('workingCopyOf：返回项目工作副本路径（products/<产品>/<项目>/）', async () => {
    const ds = makeDs(fakeProject({ productId: 3, slug: 'fg100' }));
    (ds.query as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT slug FROM products')) return [{ slug: 'router' }];
      return [];
    });
    const p = new SvnSyncProcessor(ds, null, svn as never, cg() as never, '/repo/products', () => true);

    expect(await p.workingCopyOf(fakeProject({ productId: 3, slug: 'fg100' })))
      .toBe('/repo/products/router/fg100');
  });
});
