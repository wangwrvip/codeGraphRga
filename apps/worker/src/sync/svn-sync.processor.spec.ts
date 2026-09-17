import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import type { ProjectEntity } from '@kb/db';
import { SvnSyncProcessor } from './svn-sync.processor';

const events: Array<{ kind: string; status: string; detail: string }> = [];
const projectUpdates: Array<Record<string, unknown>> = [];

const fakeProject = (over: Partial<ProjectEntity> = {}): ProjectEntity => ({
  id: 7, productId: 1, slug: 'p1', name: 'P1', svnUrl: 'https://svn.example/repo',
  credEnc: null, credIv: null, credTag: null, credUsernameMasked: null,
  hasCert: false, certEnc: null, certIv: null, certTag: null,
  lastSyncedRev: 100, status: 'creating', indexStatus: 'pending', errorMsg: null,
  createdAt: new Date(), updatedAt: new Date(), ...over,
} as ProjectEntity);

const cipher = {
  encrypt: vi.fn(),
  decrypt: vi.fn((t: { enc: string }) => JSON.stringify({ username: 'u7', password: 'pw7' })),
};

const svn = {
  info: vi.fn(), checkout: vi.fn(async () => undefined), update: vi.fn(async () => ({ output: 'At revision 105.' })),
  log: vi.fn(async () => [
    { revision: 101, author: 'a', date: '2026-01-01T00:00:00Z', message: 'm1', changedFiles: ['/x.c'] },
    { revision: 105, author: 'b', date: '2026-01-02T00:00:00Z', message: 'm2', changedFiles: [] },
  ]),
  diff: vi.fn(),
};

const cg = () => ({
  status: vi.fn(async () => ({ ok: true, exists: true })),
  init: vi.fn(), indexAll: vi.fn(),
});

function makeDs(project: ProjectEntity): DataSource {
  const repo = {
    findOneByOrFail: vi.fn(async () => project),
    update: vi.fn(async (_id: number, patch: Record<string, unknown>) => { projectUpdates.push(patch); }),
  };
  return {
    getRepository: vi.fn(() => repo),
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('INSERT INTO sync_events')) {
        const [projectId, kind, status, detail] = params as [number, string, string, string];
        expect(projectId).toBe(7);
        events.push({ kind, status, detail });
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
    events.length = 0; projectUpdates.length = 0;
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

  it('commits upsert 后推进 last_synced_rev=105 且状态 ready', async () => {
    const ds = makeDs(fakeProject());
    const p = new SvnSyncProcessor(ds, null, svn as never, cg() as never, '/repo/products', () => true);
    await p.process(job());
    const repo = (ds.getRepository as unknown as ReturnType<typeof vi.fn>)();
    expect(repo.update).toHaveBeenCalledWith(7, expect.objectContaining({ lastSyncedRev: 105, status: 'ready' }));
  });
});
