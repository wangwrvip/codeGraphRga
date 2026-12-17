import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';

const events: Array<{ projectId: number; kind: string; status: string; detail: Record<string, unknown> }> = [];
vi.mock('./audit', () => ({
  writeAudit: vi.fn(async (
    _ds: unknown,
    projectId: number,
    kind: string,
    status: string,
    detail: Record<string, unknown>,
  ) => {
    events.push({ projectId, kind, status, detail });
  }),
}));

import { IndexSyncProcessor, hasActiveCodegraphWriter, type IndexSyncDeps } from './index-sync.processor';

interface CandidateRow {
  id: number;
  slug: string;
  index_status: string;
  product_slug: string;
}

interface FreshRow {
  index_dirty: boolean;
  disabled_at: Date | null;
  index_status: string;
}

const candidate = (over: Partial<CandidateRow> = {}): CandidateRow => ({
  id: 2, slug: 'branches-mt7620', index_status: 'ready', product_slug: 'router', ...over,
});

const fresh = (over: Partial<FreshRow> = {}): FreshRow => ({
  index_dirty: true, disabled_at: null, index_status: 'ready', ...over,
});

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

interface DsOptions {
  candidates?: CandidateRow[];
  fresh?: FreshRow | null;
  lockOk?: boolean;
}

function makeDs(opts: DsOptions = {}) {
  const runner = makeRunner(opts.lockOk ?? true);
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    createQueryRunner: vi.fn(() => runner),
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params: params ?? [] });
      if (sql.startsWith('SELECT p.id, p.slug')) return opts.candidates ?? [];
      if (sql.startsWith('SELECT index_dirty')) {
        const f = opts.fresh === undefined ? fresh() : opts.fresh;
        return f ? [f] : [];
      }
      if (sql.startsWith('UPDATE projects SET index_dirty=false')) return [];
      return [];
    }),
  } as unknown as DataSource;
  return { ds, runner, queries };
}

function makeProductsRoot(product = 'router', project = 'branches-mt7620', withDb = true): string {
  const root = mkdtempSync(join(tmpdir(), 'kb-index-sync-'));
  const dir = join(root, product, project, '.codegraph');
  mkdirSync(dir, { recursive: true });
  if (withDb) writeFileSync(join(dir, 'codegraph.db'), 'x');
  return root;
}

function makeProcessor(ds: DataSource, productsRoot: string, over: Partial<IndexSyncDeps> = {}) {
  const codegraph = { sync: vi.fn(async () => undefined) };
  const processor = new IndexSyncProcessor({ ds, codegraph, productsRoot, activeWriter: () => false, ...over });
  return { processor, codegraph };
}

let roots: string[] = [];
const track = (root: string): string => { roots.push(root); return root; };

describe('IndexSyncProcessor 每日索引同步（TASK-053）', () => {
  beforeEach(() => { events.length = 0; });
  afterEach(() => {
    for (const r of roots) rmSync(r, { recursive: true, force: true });
    roots = [];
    vi.clearAllMocks();
  });

  it('无代码变更（候选为空）→ 不调用 codegraph，汇总 checked=0', async () => {
    const { ds } = makeDs({ candidates: [] });
    const { processor, codegraph } = makeProcessor(ds, track(makeProductsRoot()));

    const summary = await processor.runDaily();

    expect(codegraph.sync).not.toHaveBeenCalled();
    expect(summary).toEqual({ checked: 0, synced: 0, skipped: 0, failed: 0 });
  });

  it('dirty 且健康 → 调用 codegraph sync，成功后清 index_dirty 并写每日 ok 审计', async () => {
    const root = track(makeProductsRoot());
    const { ds, queries } = makeDs({ candidates: [candidate()], fresh: fresh() });
    const { processor, codegraph } = makeProcessor(ds, root);

    const summary = await processor.runDaily();

    const workdir = join(root, 'router', 'branches-mt7620');
    expect(codegraph.sync).toHaveBeenCalledWith(workdir);
    expect(queries.some((q) => q.sql.startsWith('UPDATE projects SET index_dirty=false') && q.params[0] === 2)).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({
      projectId: 2, kind: 'index', status: 'ok', detail: expect.objectContaining({ op: 'sync', trigger: 'daily' }),
    }));
    expect(summary).toEqual({ checked: 1, synced: 1, skipped: 0, failed: 0 });
  });

  it('无变更（扫描后 dirty 已为 false）→ 不调用 codegraph', async () => {
    const { ds, queries } = makeDs({ candidates: [candidate()], fresh: fresh({ index_dirty: false }) });
    const { processor, codegraph } = makeProcessor(ds, track(makeProductsRoot()));

    const summary = await processor.runDaily();

    expect(codegraph.sync).not.toHaveBeenCalled();
    expect(queries.some((q) => q.sql.startsWith('UPDATE projects SET index_dirty=false'))).toBe(false);
    expect(summary).toEqual({ checked: 1, synced: 0, skipped: 1, failed: 0 });
  });

  it('扫描后项目已停用 → 跳过并写 disabled 审计，不调用 codegraph', async () => {
    const { ds } = makeDs({ candidates: [candidate()], fresh: fresh({ disabled_at: new Date() }) });
    const { processor, codegraph } = makeProcessor(ds, track(makeProductsRoot()));

    const summary = await processor.runDaily();

    expect(codegraph.sync).not.toHaveBeenCalled();
    expect(events.some((e) => e.detail.skip === 'disabled')).toBe(true);
    expect(summary.skipped).toBe(1);
  });

  it('index_status 非 ready / 索引 db 缺失 → 跳过并写审计，不调用 codegraph', async () => {
    const rootReady = track(makeProductsRoot());
    const { ds: dsErr } = makeDs({ candidates: [candidate()], fresh: fresh({ index_status: 'error' }) });
    const { processor: pErr, codegraph: cgErr } = makeProcessor(dsErr, rootReady);
    await pErr.runDaily();
    expect(cgErr.sync).not.toHaveBeenCalled();
    expect(events.some((e) => e.detail.skip === 'index-unavailable')).toBe(true);

    events.length = 0;
    const rootNoDb = track(makeProductsRoot('router', 'branches-mt7620', false));
    const { ds: dsNoDb } = makeDs({ candidates: [candidate()], fresh: fresh() });
    const { processor: pNoDb, codegraph: cgNoDb } = makeProcessor(dsNoDb, rootNoDb);
    await pNoDb.runDaily();
    expect(cgNoDb.sync).not.toHaveBeenCalled();
    expect(events.some((e) => e.detail.skip === 'index-missing')).toBe(true);
  });

  it('项目咨询锁 busy（与 SVN 同步/其他路径互斥）→ 跳过并写 lock-busy 审计', async () => {
    const { ds } = makeDs({ candidates: [candidate()], fresh: fresh(), lockOk: false });
    const { processor, codegraph } = makeProcessor(ds, track(makeProductsRoot()));

    const summary = await processor.runDaily();

    expect(codegraph.sync).not.toHaveBeenCalled();
    expect(events.some((e) => e.detail.skip === 'lock-busy')).toBe(true);
    expect(summary).toEqual({ checked: 1, synced: 0, skipped: 1, failed: 0 });
  });

  it('旧 codegraph 未结束（活跃写者）→ 跳过并写 codegraph-running 审计，不启动新进程、不打断旧任务', async () => {
    const { ds } = makeDs({ candidates: [candidate()], fresh: fresh() });
    const { processor, codegraph } = makeProcessor(ds, track(makeProductsRoot()), { activeWriter: () => true });

    const summary = await processor.runDaily();

    expect(codegraph.sync).not.toHaveBeenCalled();
    expect(events.some((e) => e.detail.skip === 'codegraph-running')).toBe(true);
    expect(summary).toEqual({ checked: 1, synced: 0, skipped: 1, failed: 0 });
  });

  it('codegraph sync 失败 → 保持 dirty、不写 index_status、写含真实错误的 error 审计，任务不抛', async () => {
    const { ds, queries } = makeDs({ candidates: [candidate()], fresh: fresh() });
    const { processor, codegraph } = makeProcessor(ds, track(makeProductsRoot()));
    codegraph.sync.mockRejectedValueOnce(new Error('Failed to sync: Sync could not acquire the file lock'));

    const summary = await processor.runDaily();

    expect(codegraph.sync).toHaveBeenCalledTimes(1);
    expect(queries.some((q) => q.sql.startsWith('UPDATE projects SET index_dirty=false'))).toBe(false);
    expect(queries.some((q) => q.sql.startsWith('UPDATE projects'))).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({
      projectId: 2,
      kind: 'index',
      status: 'error',
      detail: expect.objectContaining({
        op: 'sync',
        trigger: 'daily',
        message: expect.stringContaining('file lock'),
      }),
    }));
    expect(summary).toEqual({ checked: 1, synced: 0, skipped: 0, failed: 1 });
  });
});

describe('hasActiveCodegraphWriter 在途写者探针', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kb-cg-lock-'));
    mkdirSync(join(root, '.codegraph'), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('codegraph.lock 记录存活且命令行含 codegraph 的 PID → 视为在途', () => {
    writeFileSync(join(root, '.codegraph', 'codegraph.lock'), '30');
    expect(hasActiveCodegraphWriter(root, {
      isProcessAlive: (pid) => pid === 30,
      readProcessCmdline: () => 'node .../codegraph.js sync /repo',
    })).toBe(true);
  });

  it('PID 存活但已被复用为无关进程 → 不视为在途；PID 已死 → 不视为在途', () => {
    writeFileSync(join(root, '.codegraph', 'codegraph.lock'), '30');
    expect(hasActiveCodegraphWriter(root, {
      isProcessAlive: () => true,
      readProcessCmdline: () => '/usr/bin/node worker.js',
    })).toBe(false);

    expect(hasActiveCodegraphWriter(root, {
      isProcessAlive: () => false,
      readProcessCmdline: () => 'codegraph sync',
    })).toBe(false);
  });

  it('rebuild.pid / writer.pid 的 JSON PID 同样识别；无锁文件返回 false', () => {
    expect(hasActiveCodegraphWriter(root, {
      isProcessAlive: () => true,
      readProcessCmdline: () => 'codegraph index',
    })).toBe(false);

    writeFileSync(
      join(root, '.codegraph', 'rebuild.pid'),
      JSON.stringify({ pid: 6847, mode: 'rebuild', startedAt: 1, ready: false }),
    );
    expect(hasActiveCodegraphWriter(root, {
      isProcessAlive: (pid) => pid === 6847,
      readProcessCmdline: () => 'codegraph index -f /repo',
    })).toBe(true);
  });

  it('cmdline 不可读（非 Linux/权限）但 PID 存活 → 保守视为活跃，避免误抢', () => {
    writeFileSync(join(root, '.codegraph', 'writer.pid'), JSON.stringify({ pid: 12 }));
    expect(hasActiveCodegraphWriter(root, {
      isProcessAlive: () => true,
      readProcessCmdline: () => undefined,
    })).toBe(true);
  });
});
