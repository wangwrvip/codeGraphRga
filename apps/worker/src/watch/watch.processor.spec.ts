import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import {
  HOOK_WAKE_KEY_PREFIX,
  QUEUE_WATCH,
  QUEUE_WATCH_SCAN,
  WATCH_MAX_PROJECTS_PER_TICK,
  type PlatformConfig,
} from '@kb/shared';

// —— 契约钉住用：WatchSchedulerService（T3）的 job 名必须与 WatchProcessor 的分派常量一致。
//    漂移的后果是静默的：wake-scan 会被当成单项目 watch（job.data.projectId === undefined）而每轮报错。
//    这里只做最小 mock（对账时捕获 upsertJobScheduler 的 template），不复刻 T3 的完整有状态 mock。
const schedulerTemplates: Array<{ id: string; name: string }> = [];

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(public name?: string, public opts?: unknown) {}
    async getJobSchedulers() {
      return [];
    }
    async upsertJobScheduler(id: string, _repeat: unknown, template: { name: string }) {
      schedulerTemplates.push({ id, name: template?.name });
      return { id };
    }
    async removeJobScheduler() {
      return true;
    }
    async close() {
      /* noop */
    }
  },
}));

import { Queue } from 'bullmq';
import { writeAudit } from '../sync/audit';
import { WatchSchedulerService } from './watch-scheduler.service';
import {
  PROJECT_WATCH_JOB_NAME,
  WAKE_SCAN_JOB_NAME,
  WATCH_LOCK_DURATION_MS,
  WatchProcessor,
  type WatchDeps,
} from './watch.processor';
import { WatchWorkerService } from './watch-worker.service';

/** 单元测试用的最小 PlatformConfig（只填被 WatchProcessor 消费的字段） */
function makeCfg(over: Partial<PlatformConfig['watch']> = {}): PlatformConfig {
  return {
    pg: { host: '127.0.0.1', port: 5432, user: 'kb', password: 'kb', database: 'kb' },
    redis: { host: '127.0.0.1', port: 6379 },
    masterKey: undefined,
    sessionSecret: undefined,
    adminUser: undefined,
    adminPassword: undefined,
    productsRoot: '/tmp/kb-products',
    apiPort: 3000,
    watch: { defaultIntervalSec: 60, maxProjectsPerTick: WATCH_MAX_PROJECTS_PER_TICK, wakeTickSec: 10, ...over },
    notify: { maxRevsPerMessage: 20 },
    review: { defaultTimeoutHours: 24 },
    ai: { contextBudget: 8192, diffBudget: 4096, impactBudget: 4096, outputBudgetTokens: 2000, requestTimeoutMs: 300_000 },
    llm: { maxTokens: 1024 },
    claude: { binary: 'claude' },
  };
}

type Query = { sql: string; params?: unknown[] };

/**
 * 脚本化 DataSource：
 * - `snapshots` 按调用次序喂给 repo.findOne（第一次＝状态检查读，第二次＝sync 后重读游标）；
 * - 取用完后重复最后一条，避免用例为「只读一次」的场景多写一份；
 * - 咨询锁走 QueryRunner（会话级锁必须锁在同一个连接上，见 watch.processor.ts 的说明）；
 * - 咨询锁的行形状按**真实 pg 驱动**模拟：列名取 SQL 里的别名，没写别名时回列成函数名
 *   （复审实测：`SELECT pg_advisory_unlock(...)` → `{pg_advisory_unlock: true}`；
 *   带 ` AS ok` → `{ok: true}`）。mock 不得比真实驱动「友好」，否则别名漏写永远测不出来。
 * - sync_events 是**有状态**的：插入的 watch/error 审计会被幂等闸回读，用来真实还原
 *   「上一轮同因失败 → 本轮不重复告警」的时序（而不是只靠脚本化状态喂结论）。
 */
function makeDs(plan: {
  snapshots?: Array<Record<string, unknown>>;
  commits?: number[];
  lockOk?: boolean;
  lockRow?: (alias: boolean) => unknown;
  unlockOk?: boolean;
  projectExists?: boolean;
  /** UPDATE projects（启动对账）真实驱动回的第二元：受影响行数 */
  healedProjects?: number;
} = {}) {
  const queries: Query[] = [];
  const events: Array<{ kind: string; status: string; detail: Record<string, unknown> }> = [];
  const snapshots = (plan.snapshots ?? [{}]).map((s) => ({
    id: 7,
    name: '项目甲',
    status: 'ready',
    lastSyncedRev: 4156,
    // 默认「刚刚更新过」：syncing 守卫的过期接管（D1）按 updated_at 判老，
    // 夹具给陈旧时间才代表「进程死在同步中途」，默认值必须是新鲜的，否则既有用例会被接管分支吃掉。
    updatedAt: new Date(),
    ...s,
  }));
  let reads = 0;
  const runner = {
    connect: vi.fn(async () => undefined),
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      const aliased = /AS\s+ok/i.test(sql);
      if (sql.includes('pg_try_advisory_lock')) {
        return [plan.lockRow ? plan.lockRow(aliased) : aliased ? { ok: plan.lockOk ?? true } : { pg_try_advisory_lock: plan.lockOk ?? true }];
      }
      if (sql.includes('pg_advisory_unlock')) {
        const value = plan.unlockOk ?? true;
        return [aliased ? { ok: value } : { pg_advisory_unlock: value }];
      }
      return [];
    }),
    release: vi.fn(async () => undefined),
  };
  const repo = {
    findOne: vi.fn(async () => {
      const snap = snapshots[Math.min(reads, snapshots.length - 1)];
      reads += 1;
      return plan.projectExists === false ? null : snap;
    }),
    update: vi.fn(async () => undefined),
  };
  const ds = {
    getRepository: vi.fn(() => repo),
    createQueryRunner: vi.fn(() => runner),
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.startsWith('INSERT INTO sync_events')) {
        const [, kind, status, detail] = params as [number, string, string, string];
        events.push({ kind, status, detail: JSON.parse(detail) as Record<string, unknown> });
        return [];
      }
      if (sql.includes('FROM sync_events')) {
        // 幂等闸回读：只回 watch/error 行的 message。
        // 关键：mock 必须**照着实现发出的 SQL**行事 —— 实现里带了「成功轮边界」子句才过滤，
        // 否则无条件过滤会让「缺边界的实现」也测成绿，判别力就没了（真实 SQL 由 int 用例覆盖）。
        const bounded = sql.includes("'done'");
        const errRows = events
          .map((e, i) => (e.kind === 'watch' && e.status === 'error' ? i : -1))
          .filter((i) => i >= 0);
        const boundary = bounded
          ? (events
              .map((e, i) => (e.kind === 'svn' && e.status === 'info' && e.detail.phase === 'done' ? i : -1))
              .filter((i) => i >= 0)
              .pop() ?? -1)
          : -1;
        const last = errRows.filter((i) => i > boundary).pop();
        return last === undefined ? [] : [{ message: events[last].detail.message }];
      }
      if (sql.includes('FROM commits')) return (plan.commits ?? []).map((revision) => ({ revision }));
      if (sql.startsWith('INSERT INTO notifications')) return [];
      // 启动对账（D1①）是裸 UPDATE：真实驱动回的是 [rows, rowCount] 二元组，
      // mock 必须照这个形状回，否则「忘了读 affected」的实现也能测成绿（真实形状由 int 用例守）
      if (sql.startsWith('UPDATE projects')) return [[], plan.healedProjects ?? 0];
      return [];
    }),
  } as unknown as DataSource;
  return { ds, queries, runner, repo };
}

/**
 * 只记录 add 入参的假队列（WatchProcessor 只用 add）；impact 与 watch 分属两条队列。
 *
 * `existing` 模拟 D2 的场景：同 jobId 的 impact job 已经躺在 bullmq 里（completed/failed 时
 * `add` 会**静默 no-op**，连异常都没有，所以入队前必须先 getJob 查状态）。
 */
function makeQueue(existing?: { state: string }) {
  const add = () => {
    const adds: Array<{ name: string; data: Record<string, unknown>; opts: Record<string, unknown> }> = [];
    const queue = {
      add: vi.fn(async (name: string, data: Record<string, unknown>, opts: Record<string, unknown>) => {
        adds.push({ name, data, opts });
        return { id: opts?.jobId };
      }),
    };
    return { queue, adds };
  };
  const impact = add();
  const watch = add();
  const remove = vi.fn(async () => undefined);
  // 入参不声明：这个假队列只用「被查过哪个 jobId」做断言（getJob.mock.calls），不消费 id 本身
  const getJob = vi.fn(async () =>
    existing ? { getState: async () => existing.state, remove } : undefined,
  );
  return {
    queue: { ...impact.queue, getJob } as unknown as WatchDeps['queue'],
    watchQueue: watch.queue as unknown as WatchDeps['watchQueue'],
    adds: impact.adds,
    watchAdds: watch.adds,
    getJob,
    removed: remove,
  };
}

function makeRedis(allKeys: string[]) {
  const deleted: string[] = [];
  const redis = {
    scan: async (cursor: string, _m: 'MATCH', pattern: string, _c: 'COUNT', count: number) => {
      expect(pattern).toBe(`${HOOK_WAKE_KEY_PREFIX}*`);
      const start = Number(cursor);
      const page = allKeys.slice(start, start + count);
      const next = start + page.length >= allKeys.length ? '0' : String(start + page.length);
      return [next, page] as [string, string[]];
    },
    del: async (...keys: string[]) => {
      deleted.push(...keys);
      return keys.length;
    },
  };
  return { redis, deleted, remaining: () => allKeys.filter((k) => !deleted.includes(k)) };
}

function makeSync() {
  // 参数取 unknown：SvnSyncProcessor.process 的真实签名是 Job<SvnSyncJobData>，这里只关心「被传了什么」
  return { process: vi.fn(async (_job: unknown) => undefined) };
}

function makeProcessor(
  plan: Parameters<typeof makeDs>[0] = {},
  opts: { cfg?: PlatformConfig; redisKeys?: string[]; impactJobState?: string } = {},
) {
  const { ds, queries, runner, repo } = makeDs(plan);
  const { queue, watchQueue, adds, watchAdds, getJob, removed } = makeQueue(
    opts.impactJobState ? { state: opts.impactJobState } : undefined,
  );
  const sync = makeSync();
  const fake = makeRedis(opts.redisKeys ?? []);
  const processor = new WatchProcessor({
    ds,
    svn: {} as WatchDeps['svn'],
    sync,
    queue,
    watchQueue,
    redis: opts.redisKeys ? fake.redis : undefined,
    cfg: opts.cfg ?? makeCfg(),
  });
  const audits = () =>
    queries
      .filter((q) => q.sql.startsWith('INSERT INTO sync_events'))
      .map((q) => {
        const [projectId, kind, status, detail] = q.params as [number, string, string, string];
        return { projectId, kind, status, detail: JSON.parse(detail) as Record<string, unknown> };
      });
  return { processor, ds, queries, runner, repo, sync, adds, watchAdds, audits, redis: fake, getJob, removed };
}

describe('WatchProcessor.runProjectWatch（mock DataSource/sync/queue）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('契约钉子：交给 svn 同步管道的 Job 只有 projectId/mode/id 三个字段，mode 恒为 auto', async () => {
    const { processor, sync } = makeProcessor({ snapshots: [{ lastSyncedRev: 4156 }, { lastSyncedRev: 4156 }] });
    await processor.runProjectWatch(7);

    expect(sync.process).toHaveBeenCalledTimes(1);
    const job = sync.process.mock.calls[0][0] as { id?: string; data: Record<string, unknown> };
    // 前置事实：SvnSyncProcessor.process 只读 job.data.projectId / job.data.mode / String(job.id)。
    // 多给字段会被静默忽略、少给会在同步管道里炸，所以本断言钉死形状。
    expect(Object.keys(job.data)).toEqual(['projectId', 'mode']);
    expect(job.data.projectId).toBe(7);
    expect(job.data.mode).toBe('auto');
    expect(job.id).toBe('watch:7');
  });

  it('N1：watch 是游标唯一所有者——调同步管道时显式声明 advanceCursor=true（且已持锁）', async () => {
    // last_synced_rev 是 watch 发现「新 revision」的唯一凭据。绕过 watch 的同步（管理端 sync/import/reindex、
    // 历史页自动回源）若也推进它，watch 下一轮读到 before==after 就整批静默丢弃（不建影响面/不通知/不建评审，
    // 且不写任何审计）。因此游标归属必须在**调用点**显式声明：watch 传 true，SyncWorkerService 传 false。
    // holdsProjectLock 同理：runProjectWatch 已持有咨询锁，管道再自抢同一把锁必失败而误跳过。
    const { processor, sync } = makeProcessor();
    await processor.runProjectWatch(7);

    expect(sync.process.mock.calls[0][1]).toEqual({ advanceCursor: true, holdsProjectLock: true });
  });

  it('游标 4156→4159：取 (4156,4159] 的 3 条 revision 入队 1 个 impact job，jobId=impact:7:7-4159', async () => {
    const { processor, adds, queries, audits } = makeProcessor({
      snapshots: [{ lastSyncedRev: 4156 }, { lastSyncedRev: 4159 }],
      commits: [4157, 4158, 4159],
    });
    const round = await processor.runProjectWatch(7);

    expect(round).toEqual({ revisions: [4157, 4158, 4159], batchId: '7-4159' });
    const commitQuery = queries.find((q) => q.sql.includes('FROM commits'));
    expect(commitQuery?.params).toEqual([7, 4156, 4159]);
    expect(adds).toHaveLength(1);
    expect(adds[0].name).toBe('impact');
    expect(adds[0].data).toEqual({ projectId: 7, revisions: [4157, 4158, 4159], batchId: '7-4159' });
    expect(adds[0].opts).toEqual({
      jobId: 'impact:7:7-4159',
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { age: 86400, count: 200 },
      removeOnFail: { age: 86400 },
    });
    // 只有真的投出去了才允许写成功审计（D2：原实现无条件写 phase='batch'，去重时谎报成功）
    expect(audits().some((a) => a.detail.phase === 'batch' && a.detail.batchId === '7-4159')).toBe(true);
  });

  it('D2：同 jobId 的 impact job 已 completed（游标回拨重放）→ 先 remove 再重投，写 impact-rerun 审计', async () => {
    // batchId = `${projectId}-${after}` 是内容无关的：同一个 after 重放会产出同一个 jobId，
    // 而该 job 还在 bullmq 的 completed 集合里时 `queue.add` **静默 no-op**（不抛错、返回旧 job）。
    // 手动回拨游标正是运维唯一的重放/恢复动作，撞上就是「批次永远不再执行」且毫无提示。
    const { processor, adds, getJob, removed, audits } = makeProcessor(
      { snapshots: [{ lastSyncedRev: 4156 }, { lastSyncedRev: 4159 }], commits: [4157, 4158, 4159] },
      { impactJobState: 'completed' },
    );
    const round = await processor.runProjectWatch(7);

    expect(getJob).toHaveBeenCalledWith('impact:7:7-4159');
    expect(removed).toHaveBeenCalledTimes(1);
    expect(adds).toHaveLength(1);
    expect(adds[0].opts.jobId).toBe('impact:7:7-4159');
    expect(audits().some((a) => a.detail.phase === 'impact-rerun' && a.detail.batchId === '7-4159')).toBe(true);
    expect(round).toEqual({ revisions: [4157, 4158, 4159], batchId: '7-4159' });
  });

  it('D2：同 jobId 的 impact job 已 failed（重试耗尽的批次）→ 同样重投，重放能把它救回来', async () => {
    // 比 completed 更该修的一种：前一条已经终态失败时，重放连「重新排队」都不会发生
    const { processor, adds, removed, audits } = makeProcessor(
      { snapshots: [{ lastSyncedRev: 4156 }, { lastSyncedRev: 4159 }], commits: [4157, 4158, 4159] },
      { impactJobState: 'failed' },
    );
    await processor.runProjectWatch(7);

    expect(removed).toHaveBeenCalledTimes(1);
    expect(adds).toHaveLength(1);
    expect(audits().some((a) => a.detail.phase === 'impact-rerun')).toBe(true);
  });

  it.each(['waiting', 'active', 'delayed'])(
    'D2：同 jobId 的 impact job 仍在途（%s）→ 不重复入队（这才是注释里想要的真幂等），写 impact-duplicate 审计',
    async (state) => {
      const { processor, adds, removed, audits } = makeProcessor(
        { snapshots: [{ lastSyncedRev: 4156 }, { lastSyncedRev: 4159 }], commits: [4157, 4158, 4159] },
        { impactJobState: state },
      );
      const round = await processor.runProjectWatch(7);

      expect(removed).not.toHaveBeenCalled();
      expect(adds).toHaveLength(0);
      expect(audits().some((a) => a.detail.phase === 'impact-duplicate' && a.detail.batchId === '7-4159')).toBe(true);
      expect(audits().some((a) => a.detail.phase === 'batch')).toBe(false); // 没投出去就不许写成功审计
      expect(round).toEqual({ revisions: [4157, 4158, 4159], batchId: '7-4159' });
    },
  );

  it('sync 空转（after === before）→ 不入队、返回空批次', async () => {
    const { processor, adds } = makeProcessor({
      snapshots: [{ lastSyncedRev: 4156 }, { lastSyncedRev: 4156 }],
      commits: [4157],
    });
    const round = await processor.runProjectWatch(7);

    expect(round).toEqual({ revisions: [], batchId: null });
    expect(adds).toHaveLength(0);
  });

  it('游标前进但区间内查不到 commit 行 → 不入队空载荷的 impact job', async () => {
    const { processor, adds } = makeProcessor({
      snapshots: [{ lastSyncedRev: 4156 }, { lastSyncedRev: 4159 }],
      commits: [],
    });
    const round = await processor.runProjectWatch(7);

    expect(round).toEqual({ revisions: [], batchId: null });
    expect(adds).toHaveLength(0);
  });

  it('首次启用（last_synced_rev 为 null）→ 只立基线：不动用 status 检查之外的分支，且把整段历史排除在新提交外', async () => {
    // 坑：before=0 时直接算 (0,HEAD] 会把仓库全部历史当成「新提交」→ 一次性给全量历史发通知/建评审
    const { processor, adds, audits } = makeProcessor({
      snapshots: [{ lastSyncedRev: null }, { lastSyncedRev: 4159 }],
      commits: [1, 2, 4159],
    });
    const round = await processor.runProjectWatch(7);

    expect(round).toEqual({ revisions: [], batchId: null });
    expect(adds).toHaveLength(0);
    expect(audits().some((a) => a.detail.phase === 'baseline' && a.detail.head === 4159)).toBe(true);
  });

  it('项目正在同步（status=syncing）→ 跳过：不调 sync.process、不入队，写 skip 审计', async () => {
    const { processor, sync, adds, audits, runner } = makeProcessor({ snapshots: [{ status: 'syncing' }] });
    const round = await processor.runProjectWatch(7);

    expect(round).toEqual({ revisions: [], batchId: null });
    expect(sync.process).not.toHaveBeenCalled();
    expect(adds).toHaveLength(0);
    expect(audits()).toEqual([
      { projectId: 7, kind: 'watch', status: 'info', detail: { phase: 'skip', skip: 'already-syncing' } },
    ]);
    expect(runner.connect).not.toHaveBeenCalled(); // 状态检查在拿锁之前，不必占用连接
  });

  it('D1②：status=syncing 但 updated_at 早于租约（进程/线程死在同步中途）→ 不再跳过，交出咨询锁做真互斥', async () => {
    // 守卫原本没有任何过期接管：进程被杀在 svn update 与终态之间，status 就永远停在 syncing，
    // 此后每一轮（含 BullMQ 的 stalled 重试）都命中同一守卫 → watch 路径永久死亡且只写 info 跳过审计（静默）。
    const { processor, sync, adds, audits, runner } = makeProcessor({
      snapshots: [{ status: 'syncing', updatedAt: new Date(Date.now() - 20 * 60_000) }],
    });
    const round = await processor.runProjectWatch(7);

    expect(sync.process).toHaveBeenCalledTimes(1); // 陈旧 syncing 不再是死刑
    expect(runner.connect).toHaveBeenCalled(); // 真互斥交给会话级咨询锁
    expect(audits().some((a) => a.detail.phase === 'takeover' && a.detail.skip === 'stale-syncing')).toBe(true);
    expect(audits().some((a) => a.detail.skip === 'already-syncing')).toBe(false);
    expect(adds).toHaveLength(0);
    expect(round).toEqual({ revisions: [], batchId: null });
  });

  it('D1②：status=syncing 且 updated_at 缺失 → 按陈旧处理（宁可多试一次咨询锁，也不永久跳过）', async () => {
    // updated_at 是 NOT NULL 列，取不到只可能是查询/装配出错；此时 fail-open 到咨询锁是安全的兜底
    const { processor, sync, audits } = makeProcessor({ snapshots: [{ status: 'syncing', updatedAt: undefined }] });
    await processor.runProjectWatch(7);

    expect(sync.process).toHaveBeenCalledTimes(1);
    expect(audits().some((a) => a.detail.phase === 'takeover')).toBe(true);
  });

  it('拿不到咨询锁（另一进程正在同步同一项目）→ 跳过并释放 QueryRunner', async () => {
    const { processor, sync, adds, audits, runner } = makeProcessor({ lockOk: false });
    const round = await processor.runProjectWatch(7);

    expect(round).toEqual({ revisions: [], batchId: null });
    expect(sync.process).not.toHaveBeenCalled();
    expect(adds).toHaveLength(0);
    expect(audits()).toEqual([
      { projectId: 7, kind: 'watch', status: 'info', detail: { phase: 'skip', skip: 'lock-busy' } },
    ]);
    expect(runner.release).toHaveBeenCalled();
    // 没拿到锁就不该解锁（否则会解掉别人的锁）
    expect(runner.query.mock.calls.filter(([sql]) => String(sql).includes('pg_advisory_unlock'))).toHaveLength(0);
  });

  it('sync 抛错 → 异常上抛给 BullMQ，且同一条连接上解锁并释放（会话级锁不能跨连接释放）', async () => {
    const { processor, sync, runner, audits } = makeProcessor();
    sync.process.mockRejectedValueOnce(new Error('svn: E170001: 认证失败'));

    await expect(processor.runProjectWatch(7)).rejects.toThrow('svn: E170001: 认证失败');

    const lockCalls = runner.query.mock.calls.filter(([sql]) => String(sql).includes('pg_try_advisory_lock'));
    const unlockCalls = runner.query.mock.calls.filter(([sql]) => String(sql).includes('pg_advisory_unlock'));
    expect(lockCalls).toHaveLength(1);
    expect(unlockCalls).toHaveLength(1);
    expect(lockCalls[0][1]).toEqual([4711, 7]);
    expect(unlockCalls[0][1]).toEqual([4711, 7]);
    // 同一 QueryRunner（同一连接）才可能真正解开：这正是用 QueryRunner 而非 ds.query 的原因
    expect(runner.release).toHaveBeenCalled();
    expect(audits().some((a) => a.status === 'error')).toBe(false); // 终态语义由 watch-worker 负责，处理器不自作主张
  });

  it('解锁返回非 true 才告警：真实驱动列名（别名）下 true 必须静默通过', async () => {
    // 回归防线：解锁 SQL 曾漏写 ` AS ok`，真实驱动回的行是 {pg_advisory_unlock:true}，
    // 读 unlocked[0].ok 恒 undefined → 每一轮健康解锁都误报「连接可能仍在持锁」，
    // 而真要防的 false 反而检不出来。本用例在旧列名假设下必红。
    const { processor, sync, runner } = makeProcessor({ unlockOk: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sync.process.mockRejectedValueOnce(new Error('原始异常'));

    await expect(processor.runProjectWatch(7)).rejects.toThrow('原始异常');

    const unlockSql = runner.query.mock.calls.map(([sql]) => String(sql)).find((sql) => sql.includes('pg_advisory_unlock'));
    expect(unlockSql).toContain('AS ok');
    expect(warn.mock.calls.flat().join(' ')).not.toMatch(/咨询锁/);
    warn.mockRestore();
  });

  it('解锁返回 false（本会话并未持锁）→ 告警留痕，但绝不覆盖原始异常', async () => {
    // 这是这套锁设计最怕的回归：解锁落到别人的会话/失败时不吭声，本进程就会一直握着锁。
    const { processor, sync, runner } = makeProcessor({ unlockOk: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sync.process.mockRejectedValueOnce(new Error('原始异常'));

    await expect(processor.runProjectWatch(7)).rejects.toThrow('原始异常');

    expect(runner.query.mock.calls.map(([sql]) => String(sql)).some((sql) => sql.includes('pg_advisory_unlock'))).toBe(true);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/咨询锁/);
    warn.mockRestore();
  });

  it('项目不存在 → 抛错（交由 BullMQ 重试/终态，不静默吞掉）', async () => {
    const { processor, sync } = makeProcessor({ projectExists: false });
    await expect(processor.runProjectWatch(7)).rejects.toThrow('7');
    expect(sync.process).not.toHaveBeenCalled();
  });

  it('停用项目：入口闸门返回空轮、零次 sync.process、写 watch/info{phase:skip,skip:disabled}', async () => {
    const { processor, sync, audits, runner, repo, ds } = makeProcessor({ snapshots: [{ disabledAt: new Date() }] });
    const r = await processor.runProjectWatch(7);
    expect(r).toEqual({ revisions: [], batchId: null });
    expect(sync.process).not.toHaveBeenCalled();
    expect(audits().some((a) => a.status === 'info' && a.detail.phase === 'skip' && a.detail.skip === 'disabled')).toBe(true);
    expect(runner.connect).not.toHaveBeenCalled();          // 闸门在咨询锁之前：锁都没去拿
    // 与上一条互补：`runner.connect` 只证明「没连上连接」，而闸门若被落在 `createQueryRunner()` 与 `connect()`
    // 之间，那条断言照样通过（连接对象建了却没 connect）。这一条把「连 QueryRunner 都不该建」钉死——
    // 停用路径完全不碰数据库连接（这也是把闸门放在咨询锁之前的一半理由）。
    expect(ds.createQueryRunner).not.toHaveBeenCalled();
    const entryOpts = (repo.findOne.mock.calls[0] as [{ select?: Record<string, boolean> }])[0];
    expect(entryOpts.select?.disabledAt).toBe(true);        // 投影契约：入口确实把 disabled_at 读回来了
  });

  it('停用优先于 syncing：status=syncing + 已停用 ⇒ 走 disabled，不写 already-syncing', async () => {
    const { processor, sync, audits } = makeProcessor({ snapshots: [{ status: 'syncing', disabledAt: new Date() }] });
    await processor.runProjectWatch(7);
    expect(sync.process).not.toHaveBeenCalled();
    expect(audits().some((a) => a.detail.skip === 'already-syncing')).toBe(false);
    expect(audits().some((a) => a.detail.skip === 'disabled')).toBe(true);
  });
});

describe('WatchProcessor.runWakeScan（Redis 唤醒键 → watch-now job）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('两个唤醒键 → 入队 2 个 watch-now job 并逐个删除键', async () => {
    const { processor, watchAdds, redis } = makeProcessor({}, { redisKeys: [`${HOOK_WAKE_KEY_PREFIX}7`, `${HOOK_WAKE_KEY_PREFIX}9`] });
    const woken = await processor.runWakeScan();

    expect(woken).toBe(2);
    expect(watchAdds.map((a) => a.name)).toEqual([PROJECT_WATCH_JOB_NAME, PROJECT_WATCH_JOB_NAME]);
    expect(watchAdds.map((a) => a.data)).toEqual([{ projectId: 7 }, { projectId: 9 }]);
    expect(new Set(redis.deleted)).toEqual(new Set([`${HOOK_WAKE_KEY_PREFIX}7`, `${HOOK_WAKE_KEY_PREFIX}9`]));
  });

  it('无唤醒键 → 入队 0 个，且不对空键列表调 del（ioredis 的 del 无参即报错）', async () => {
    const { processor, watchAdds, redis } = makeProcessor({}, { redisKeys: [] });
    expect(await processor.runWakeScan()).toBe(0);
    expect(watchAdds).toHaveLength(0);
    expect(redis.deleted).toHaveLength(0);
  });

  it('单轮项目数上限生效：60 个键 / 上限 50 → 只入队并删除 id 最小的 50 个，未处理的 10 个留给下一轮', async () => {
    const keys = Array.from({ length: 60 }, (_, i) => `${HOOK_WAKE_KEY_PREFIX}${i + 1}`);
    const { processor, watchAdds, redis } = makeProcessor({}, { redisKeys: keys, cfg: makeCfg({ maxProjectsPerTick: 50 }) });
    const woken = await processor.runWakeScan();

    expect(woken).toBe(50);
    expect(watchAdds).toHaveLength(50);
    expect(watchAdds.map((a) => a.data.projectId)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(redis.remaining()).toEqual(Array.from({ length: 10 }, (_, i) => `${HOOK_WAKE_KEY_PREFIX}${i + 51}`));
  });

  it('上限被空串环境变量渲染成 0 → 回落到默认上限（不静默扫 0 个项目）', async () => {
    const keys = Array.from({ length: 5 }, (_, i) => `${HOOK_WAKE_KEY_PREFIX}${i + 1}`);
    const { processor, watchAdds } = makeProcessor({}, { redisKeys: keys, cfg: makeCfg({ maxProjectsPerTick: Number('') }) });

    expect(await processor.runWakeScan()).toBe(5);
    expect(watchAdds).toHaveLength(5);
  });

  it('格式非法的唤醒键（非数字 / 空串 / 负数）不入队，但被清理掉，不占住下一轮预算', async () => {
    const { processor, watchAdds, redis } = makeProcessor(
      {},
      { redisKeys: [`${HOOK_WAKE_KEY_PREFIX}7`, `${HOOK_WAKE_KEY_PREFIX}abc`, `${HOOK_WAKE_KEY_PREFIX}`, `${HOOK_WAKE_KEY_PREFIX}-3`] },
    );
    const woken = await processor.runWakeScan();

    expect(woken).toBe(1);
    expect(watchAdds.map((a) => a.data.projectId)).toEqual([7]);
    expect(new Set(redis.deleted)).toEqual(
      new Set([`${HOOK_WAKE_KEY_PREFIX}7`, `${HOOK_WAKE_KEY_PREFIX}abc`, `${HOOK_WAKE_KEY_PREFIX}`, `${HOOK_WAKE_KEY_PREFIX}-3`]),
    );
  });

  it('未注入 Redis 客户端 → 明确报错（而不是静默把唤醒路径关掉）', async () => {
    const { processor } = makeProcessor({}, {});
    await expect(processor.runWakeScan()).rejects.toThrow(/Redis/);
  });

  it('watch-now job 不设自定义 jobId：2 段带冒号的 id 会被 bullmq 拒绝，稳定 id 又会吞掉后续唤醒', async () => {
    const { processor, watchAdds } = makeProcessor({}, { redisKeys: [`${HOOK_WAKE_KEY_PREFIX}7`] });
    await processor.runWakeScan();

    // 键存在性断言：一旦有人加回 jobId，无论值是什么都会在这里失败
    expect('jobId' in watchAdds[0].opts).toBe(false);
    expect(watchAdds[0].opts).toEqual({
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    });
  });

  it('hook 唤醒路径：提升照常发生，但提升出的那一轮在闸门处空转', async () => {
    // 停用闸门**不能**上移到唤醒这一层：唤醒的项目 id 来自 Redis 键（hook 写入的），永不经 DB 过滤，
    // 所以唤醒路径必须照旧提升、照旧消费唤醒键——否则键会残留到下一轮（`del` 只在入队成功后才发生）。
    // 而提升出的 watch-now job 落到 runProjectWatch 时正好就是闸门要拦的那一条：空轮 + skip 审计。
    const key = `${HOOK_WAKE_KEY_PREFIX}7`;
    const { processor, sync, audits, watchAdds, redis } = makeProcessor(
      { snapshots: [{ disabledAt: new Date() }] },   // 入口读回的行：已停用
      { redisKeys: [key] },
    );

    await processor.runWakeScan();
    expect(watchAdds.map((a) => a.data)).toEqual([{ projectId: 7 }]);   // 唤醒这一层不判停用：照常提升为 watch job
    expect(new Set(redis.deleted)).toEqual(new Set([key]));             // 唤醒键被消费（不残留到下一轮）

    await processor.runProjectWatch(7);                                 // 提升出的那一轮落到闸门
    expect(sync.process).not.toHaveBeenCalled();                        // ⇒ 零同步、零游标推进
    expect(audits().some((a) => a.detail.skip === 'disabled')).toBe(true);
  });
});

describe('watch 分派与 T3 调度器的 job 名契约', () => {
  beforeEach(() => {
    schedulerTemplates.length = 0;
  });

  it('契约钉住：调度器建的两个 job 名与 WatchProcessor 的分派常量逐字一致', async () => {
    const ds = {
      getRepository: () => ({ find: async () => [{ id: 1, watchIntervalSec: null }] }),
    } as unknown as DataSource;
    await new WatchSchedulerService(
      ds,
      new Queue(QUEUE_WATCH) as never,
      makeCfg(),
      new Queue(QUEUE_WATCH_SCAN) as never,
    ).syncSchedules();

    const names = Object.fromEntries(schedulerTemplates.map((t) => [t.id, t.name]));
    expect(names['watch:1']).toBe(PROJECT_WATCH_JOB_NAME);
    expect(names['watch-scan']).toBe(WAKE_SCAN_JOB_NAME);
  });
});

describe('WatchWorkerService.reconcileStaleSyncing（D1① 启动对账）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('启动时把上一个进程死在同步中途遗留的 syncing 回收成 ready，并回读受影响行数', async () => {
    // 时间界 = 租约（而非「本进程启动时刻」）：任何合法的 syncing 都活不过一个租约
    // （管道自己的 lockDuration 与 svn 超时都 ≤ 它），所以「早于 now-租约」是可证明的死亡判据。
    const { ds, queries } = makeDs({ healedProjects: 2 });
    const healed = await new WatchWorkerService(ds).reconcileStaleSyncing();

    // 裸 query() 的 UPDATE/DELETE 回的是 [rows, rowCount] 二元组：不读 affected 只会拿到数组或 undefined
    expect(healed).toBe(2);
    const stmt = queries.find((q) => q.sql.startsWith('UPDATE projects'));
    expect(stmt?.sql).toMatch(/SET\s+status\s*=\s*'ready'/);
    expect(stmt?.sql).toMatch(/WHERE\s+status\s*=\s*'syncing'\s+AND\s+updated_at\s*<\s*\$1/);
    // 阈值必须是「现在 - 租约」：邻居正在跑的同步（updated_at 刚刚写过）因此被保住
    const threshold = (stmt?.params as unknown[])[0] as Date;
    expect(threshold).toBeInstanceOf(Date);
    expect(Math.abs(Date.now() - WATCH_LOCK_DURATION_MS - threshold.getTime())).toBeLessThan(5_000);
  });
});

describe('WatchWorkerService.handleJobFailed（终态告警）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const failedJob = (over: Record<string, unknown> = {}) =>
    ({ id: 'watch-now:7', name: PROJECT_WATCH_JOB_NAME, data: { projectId: 7 }, opts: { attempts: 1 }, attemptsMade: 1, ...over }) as never;

  it('重试未耗尽 → 只告警不落库（不误报终态）', async () => {
    const { ds, repo, queries } = makeDs({});
    const svc = new WatchWorkerService(ds);
    await svc.handleJobFailed(failedJob({ opts: { attempts: 3 }, attemptsMade: 1 }), new Error('第一次失败'));

    expect(repo.update).not.toHaveBeenCalled();
    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO sync_events'))).toHaveLength(0);
    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO notifications'))).toHaveLength(0);
  });

  it('重试耗尽 → 项目置 error + watch/error 审计 + 给所有 admin 投递 level=alert 站内信', async () => {
    const { ds, repo, queries } = makeDs({ snapshots: [{ id: 7, name: '项目甲', status: 'syncing', lastSyncedRev: 4156 }] });
    const svc = new WatchWorkerService(ds);
    await svc.handleJobFailed(failedJob(), new Error('svn: E170013: 无法连接'));

    expect(repo.update).toHaveBeenCalledWith(7, { status: 'error', errorMsg: 'svn: E170013: 无法连接' });
    const audit = queries.find((q) => q.sql.startsWith('INSERT INTO sync_events'));
    expect(audit?.params?.slice(0, 3)).toEqual([7, 'watch', 'error']);
    expect(JSON.parse(String(audit?.params?.[3]))).toEqual({ phase: 'final', message: 'svn: E170013: 无法连接' });

    const note = queries.find((q) => q.sql.startsWith('INSERT INTO notifications'));
    // 站内信兜底：一次写入全部管理员，level 为 alert
    // （T10 的 A.3：SQL 已归口 @kb/shared 的 writeInboxToAdmins，故这里断言**语义**而不是 SQL 文本——
    //  收件人=全部 admin、level=alert、四个业务参数逐字不变；行为面由 watch.int.spec 的真实库用例守住）
    expect(String(note?.sql)).toMatch(/FROM users WHERE role\s*=\s*'admin'/);
    expect(note?.params?.[4]).toBe('alert');
    expect(note?.params?.[0]).toBe(7);
    expect(String(note?.params?.[1])).toContain('项目甲');
    expect(String(note?.params?.[2])).toContain('svn: E170013: 无法连接');
    expect(note?.params?.[3]).toBe('/projects/7');
  });

  it('同因重复失败（watch 路径一次失败即终态）→ 站内信只插一次，其余轮次只回写+审计', async () => {
    // 契约是「重试耗尽才终态告警」，但 watch 路径的重试上限是 1：任何一次瞬时失败都会立刻终态化，
    // 而 T3 调度器每个间隔照常投递下一轮 → 持续失败会变成每 tick 一批 admin 告警（无去重、无静默）。
    // 时序必须与生产一致：SvnSyncProcessor 开头就把 status 置 syncing、errorMsg 置 null，
    // 所以终态化时读到的 status 恒为 'syncing' —— 去重键只能落在审计行上（详见实现注释）。
    const { ds, repo, queries } = makeDs({
      snapshots: [
        { status: 'syncing', errorMsg: null },
        { status: 'syncing', errorMsg: null },
      ],
    });
    const svc = new WatchWorkerService(ds);
    const err = new Error('svn: E155004: 工作副本被锁');

    await svc.handleJobFailed(failedJob(), err); // 第一次：还没终态化过 → 告警
    await svc.handleJobFailed(failedJob(), err); // 同一失败原因的第二轮（管道又把 status 置回 syncing）→ 不再刷告警

    const notes = queries.filter((q) => q.sql.startsWith('INSERT INTO notifications'));
    expect(notes).toHaveLength(1);
    // 回写与审计仍然每轮都留（状态与事件时间线要真实反映「又失败了一次」）
    expect(repo.update).toHaveBeenCalledTimes(2);
    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO sync_events'))).toHaveLength(2);
  });

  it('失败原因变化（新故障）→ 仍然要告警（幂等闸只挡同因重复）', async () => {
    const { ds, queries } = makeDs({ snapshots: [{ status: 'syncing', errorMsg: null }] });
    const svc = new WatchWorkerService(ds);

    await svc.handleJobFailed(failedJob(), new Error('故障甲'));
    await svc.handleJobFailed(failedJob(), new Error('故障乙'));

    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO notifications'))).toHaveLength(2);
  });

  it('跨事故不复用去重键：失败 M → 告警 → 一轮成功 → 再次失败 M → 必须再告警', async () => {
    // 键若只是「历史上最后一条 watch/error」，那条 error 会一直留着（成功轮不写 error），
    // 于是「失败 → 恢复 → 又一个独立故障、文案恰好相同」会被永久静默 —— 而「失败没人看见」
    // 正是这个功能要防的。SvnError 文案内嵌 URL，同一项目跨故障逐字相同完全可能。
    const { ds, queries } = makeDs({ snapshots: [{ status: 'syncing', errorMsg: null }] });
    const svc = new WatchWorkerService(ds);
    const err = new Error('svn: E170013: Unable to connect to a repository at URL file:///repo');

    await svc.handleJobFailed(failedJob(), err); // 事故 1 → 告警

    // 一轮成功：真实管道会写 `svn/info{phase:'done'}`（成功轮唯一的收尾审计），这里用同一个 writeAudit 写
    await writeAudit(ds, 7, 'svn', 'info', { phase: 'done', head: 4159 });

    await svc.handleJobFailed(failedJob(), err); // 事故 2（独立故障、文案相同）→ 必须再告警

    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO notifications'))).toHaveLength(2);
  });

  it('同一事故内（成功轮之间）仍然去重：失败 M 连续两轮 → 只告警一次', async () => {
    const { ds, queries } = makeDs({ snapshots: [{ status: 'syncing', errorMsg: null }] });
    const svc = new WatchWorkerService(ds);
    const err = new Error('svn: E155004: 工作副本被锁');

    await svc.handleJobFailed(failedJob(), err);
    await svc.handleJobFailed(failedJob(), err); // 中间没有成功轮 → 同一次事故

    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO notifications'))).toHaveLength(1);
  });

  it('无项目维度（wake-scan 失败）→ 不写项目态、不误发站内信', async () => {
    const { ds, repo, queries } = makeDs({});
    const svc = new WatchWorkerService(ds);
    await svc.handleJobFailed({ id: 'watch-scan', name: WAKE_SCAN_JOB_NAME, data: {}, opts: {}, attemptsMade: 1 } as never, new Error('Redis 不可达'));

    expect(repo.update).not.toHaveBeenCalled();
    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO notifications'))).toHaveLength(0);
  });

  it('项目已删除 → 不写（audit/notifications 都有外键，写入只会持续报错）', async () => {
    const { ds, repo, queries } = makeDs({ projectExists: false });
    const svc = new WatchWorkerService(ds);
    await svc.handleJobFailed(failedJob(), new Error('boom'));

    expect(repo.update).not.toHaveBeenCalled();
    expect(queries.filter((q) => q.sql.startsWith('INSERT INTO notifications'))).toHaveLength(0);
  });

  it('终态回写自身失败 → 不向外抛（失败路径不能把 worker 打挂）', async () => {
    const { ds, repo } = makeDs({});
    repo.update.mockRejectedValueOnce(new Error('db down'));
    const svc = new WatchWorkerService(ds);

    await expect(svc.handleJobFailed(failedJob(), new Error('boom'))).resolves.toBeUndefined();
  });
});

/**
 * 生产装配的接线纪律（N-1）。
 *
 * 本条用**源码断言**而不是行为断言，理由与 `apps/web/src/views/review-detail-wiring.spec.ts` 同款：
 * 本仓反复出现的失败模式是「交付物本身有测试、但**生产路径零调用者**」（T7 的 ImpactPanel、T12 的
 * no-op 超时 hook、T13 的 aiQueue，以及 N-1 的 `syncProjectSchedule`）。`WatchWorkerService.onModuleInit`
 * 需要真 Redis 才能起，单测里构造不出来，所以用「装配处真的把对账器传进去了」把守这道缝：
 * 一旦有人把 `scheduler:` 从 processor 的 deps 里摘掉，调度会静默退回「只有重启才生效」，
 * 而**所有行为用例仍然全绿**——正是需要这条断言的原因。
 */
describe('WatchWorkerService 装配纪律：wake-scan 对账器必须真的传给 processor', () => {
  const src = readFileSync(join(__dirname, 'watch-worker.service.ts'), 'utf8');

  it('onModuleInit 里把 WatchSchedulerService 实例作为 processor 的 scheduler 依赖传入', () => {
    expect(src).toMatch(/new WatchSchedulerService\s*\(/);
    expect(src).toMatch(/scheduler:\s*this\.scheduler/);
    // 顺序也有语义：对账器必须在 processor 之前建好，否则传进去的是 undefined
    expect(src.indexOf('new WatchSchedulerService')).toBeLessThan(src.indexOf('new WatchProcessor'));
  });

  it('WatchProcessor 真的调用了 syncSchedules（否则注入了也白注）', () => {
    const proc = readFileSync(join(__dirname, 'watch.processor.ts'), 'utf8');
    expect(proc).toMatch(/this\.scheduler\?\.syncSchedules\(\)/);
  });

  it('扫描 worker 真的连在独立队列 QUEUE_WATCH_SCAN 上（拆分只做一半 = 扫描 job 永远 waiting）', () => {
    // 缺陷 D 的修复是「调度挪队列 + worker 挪队列」两半：只挪调度会造出一堆没人消费的 job，
    // 只挪 worker 则新队列永远没调度——两者都必须钉住。
    expect(src).toMatch(/this\.scanQueue = new Queue\(QUEUE_WATCH_SCAN/);
    expect(src).toMatch(/new WatchSchedulerService\(\s*this\.ds,\s*this\.watchQueue as WatchQueue,\s*cfg,\s*this\.scanQueue as WatchQueue,?\s*\)/);
    expect(src).toMatch(/this\.scanWorker = new Worker\(QUEUE_WATCH_SCAN/);
  });
});
