import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import type { ProjectEntity } from '@kb/db';

const events: Array<{ kind: string; status: string; detail: Record<string, unknown> }> = [];
vi.mock('./audit', () => ({
  writeAudit: vi.fn(async (_ds: unknown, _p: number, kind: string, status: string, detail: Record<string, unknown>) => {
    events.push({ kind, status, detail });
  }),
}));

import { SvnSyncProcessor } from './svn-sync.processor';

const updates: Array<Record<string, unknown>> = [];

function makeDsWith(project: ProjectEntity): DataSource {
  const repo = {
    findOneByOrFail: vi.fn(async () => project),
    update: vi.fn(async (_id: number, patch: Record<string, unknown>) => { updates.push(patch); }),
  };
  // 队列路径的执行权闸门走 QueryRunner 咨询锁：默认拿得到锁（本 spec 只关心索引接管）。
  // 注意取锁 SQL 是 pg_**try**_advisory_lock——匹配 'pg_advisory' 会漏掉它而误走 lock-busy 跳过
  const runner = {
    connect: vi.fn(async () => undefined),
    query: vi.fn(async (sql: string) => (sql.includes('advisory') ? [{ ok: true }] : [])),
    release: vi.fn(async () => undefined),
  };
  return {
    getRepository: vi.fn(() => repo),
    createQueryRunner: vi.fn(() => runner),
    query: vi.fn(async () => []),
  } as unknown as DataSource;
}

const project = (): ProjectEntity => ({
  id: 9, productId: 1, slug: 'fgv100', name: 'FGV100', svnUrl: 'https://192.168.7.208/svn/x',
  credEnc: null, credIv: null, credTag: null, credUsernameMasked: null,
  hasCert: false, certEnc: null, certIv: null, certTag: null,
  lastSyncedRev: 4160, status: 'syncing', indexStatus: 'pending', errorMsg: null,
  createdAt: new Date(), updatedAt: new Date(),
} as ProjectEntity);

const job = (mode?: 'auto' | 'reindex') =>
  ({ id: 'project:9:sync', data: { projectId: 9, mode } } as unknown as Job);

function makeProcessor(codegraph: {
  status: ReturnType<typeof vi.fn>; init: ReturnType<typeof vi.fn>;
  indexAll: ReturnType<typeof vi.fn>; sync: ReturnType<typeof vi.fn>;
}) {
  return new SvnSyncProcessor(makeDsWith(project()), null, {
    // update 返回 {output}：索引同步闸门读 svn 输出判定是否需要增量索引
    update: vi.fn(async () => ({ output: "Updating '.':\nAt revision 4200.\n" })),
    checkout: vi.fn(), log: vi.fn(async () => []),
    // 仓库 youngest 取在游标之后，让本用例继续走「有区间 → 调 log」的原路径
    // （本 spec 只关心索引接管，log 返回空不影响其断言）
    info: vi.fn(async () => ({ url: 'https://192.168.7.208/svn/x', revision: 4200 })),
    diff: vi.fn(),
  } as never, codegraph as never, '/repo/products');
}

describe('索引接管与重建（FGV100 接管路径，设计第 5 节 ③）', () => {
  beforeEach(() => { updates.length = 0; events.length = 0; });

  it('已有健康 .codegraph → 跳过 indexAll，indexStatus=ready，审计 skip-healthy', async () => {
    const codegraph = { status: vi.fn(async () => ({ ok: true, exists: true, raw: {} })), init: vi.fn(), indexAll: vi.fn(), sync: vi.fn() };
    const p = makeProcessor(codegraph);
    await p.process(job('auto'));
    expect(codegraph.indexAll).not.toHaveBeenCalled();
    expect(codegraph.init).not.toHaveBeenCalled();
    expect(updates.some((u) => u.indexStatus === 'ready')).toBe(true);
    expect(events.some((e) => e.kind === 'index' && e.detail.op === 'skip-healthy')).toBe(true);
  });

  it('无索引 → init + indexAll，indexStatus 经 building 到 ready', async () => {
    const codegraph = {
      status: vi.fn(async () => ({ ok: false, exists: false, raw: {} })),
      init: vi.fn(async () => undefined), indexAll: vi.fn(async () => undefined), sync: vi.fn(async () => undefined),
    };
    const p = makeProcessor(codegraph);
    await p.process(job('auto'));
    expect(codegraph.init).toHaveBeenCalled();
    expect(codegraph.indexAll).toHaveBeenCalled();
    expect(updates.some((u) => u.indexStatus === 'building')).toBe(true);
    expect(updates.some((u) => u.indexStatus === 'ready')).toBe(true);
  });

  it('索引抛错 → 任务不 reject（svn 数据不回滚），indexStatus=error', async () => {
    const codegraph = {
      status: vi.fn(async () => ({ ok: false, exists: false, raw: {} })),
      init: vi.fn(async () => { throw new Error('index boom'); }), indexAll: vi.fn(), sync: vi.fn(),
    };
    const p = makeProcessor(codegraph);
    await expect(p.process(job('auto'))).resolves.toBeUndefined();
    expect(updates.some((u) => u.indexStatus === 'error')).toBe(true);
    expect(updates[updates.length - 1]).toMatchObject({ status: 'ready' }); // svn 数据照常就绪
  });

  it('reindex 模式：跳过健康检查，强制重建（force=true）', async () => {
    const codegraph = {
      status: vi.fn(async () => ({ ok: true, exists: true, raw: {} })),
      init: vi.fn(async () => undefined), indexAll: vi.fn(async () => undefined), sync: vi.fn(async () => undefined),
    };
    const p = makeProcessor(codegraph);
    await p.process(job('reindex'));
    expect(codegraph.indexAll).toHaveBeenCalledWith(expect.any(String), { force: true });
    expect(events.some((e) => e.kind === 'index' && e.detail.op === 'rebuild')).toBe(true);
  });
});
