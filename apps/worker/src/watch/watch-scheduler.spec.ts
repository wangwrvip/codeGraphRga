import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import {
  QUEUE_WATCH,
  QUEUE_WATCH_SCAN,
  SVN_BACKOFF_DELAY_MS,
  SVN_RETRY_ATTEMPTS,
  type PlatformConfig,
  type WatchJobData,
  type WatchScanJobData,
} from '@kb/shared';

// —— 照抄 apps/api/src/queue/jobid.spec.ts 的 vi.mock('bullmq') 模式，但现状做成有状态：
//    upsert 按 schedulerId 覆盖写、getJobSchedulers 回读、removeJobScheduler 注销。
//    语义按真实 bullmq 5.81.5 校准（本地用真 Redis 验过）：同 id 反复 upsert 只有一条；
//    老 API 建的 repeatable 也会出现在 getJobSchedulers 里，但 key 是 md5 摘要、没有 template。
//    **两个队列各自独立存储**（真实 Redis 里 bull:<queue>:repeat:<id> 就是按队列隔离的），
//    `state.schedulers` 保留为 watch 队列的别名以兼容既有断言。
type Scheduler = { key: string; name: string; every: number; template?: any };

const state = {
  watch: new Map<string, Scheduler>(),
  scan: new Map<string, Scheduler>(),
  get schedulers(): Map<string, Scheduler> {
    return this.watch;
  },
  upserts: [] as Array<{ id: string; repeat: any; template: any; queue: string }>,
  removed: [] as string[],
  removedOn: [] as Array<{ id: string; queue: string }>,
  closed: 0,
  created: [] as Array<{ name: string; opts: any }>,
};

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(public name: string, public opts?: any) {
      state.created.push({ name, opts });
    }
    private get store(): Map<string, Scheduler> {
      return this.name === QUEUE_WATCH_SCAN ? state.scan : state.watch;
    }
    async getJobSchedulers() {
      return [...this.store.values()].map((s) => ({ key: s.key, name: s.name, every: s.every, template: s.template }));
    }
    async upsertJobScheduler(id: string, repeat: any, template: any) {
      state.upserts.push({ id, repeat, template, queue: this.name });
      this.store.set(id, { key: id, name: template?.name ?? 'project-watch', every: Number(repeat?.every), template });
      return { id };
    }
    async removeJobScheduler(id: string) {
      state.removed.push(id);
      state.removedOn.push({ id, queue: this.name });
      // 真实语义（bullmq 5.81.5 真 Redis 实测）：删掉存在的 scheduler → true；id 不存在 → false。
      // queue.js 里写作 `return !removed`，但 lua 回的是「未找到」指示，取反后就是正常布尔语义。
      return this.store.delete(id);
    }
    async close() {
      state.closed++;
    }
  },
}));

import { Queue } from 'bullmq';
import { WatchProcessor } from './watch.processor';
import { WatchSchedulerService } from './watch-scheduler.service';

type WatchQueue = Queue<WatchJobData | WatchScanJobData>;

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
    watch: { defaultIntervalSec: 60, maxProjectsPerTick: 50, wakeTickSec: 10, ...over },
    notify: { maxRevsPerMessage: 20 },
    review: { defaultTimeoutHours: 24 },
    ai: { contextBudget: 8192, diffBudget: 4096, impactBudget: 4096, outputBudgetTokens: 2000, requestTimeoutMs: 300_000 },
    llm: { maxTokens: 1024 },
    claude: { binary: 'claude' },
  };
}

type Row = { id: number; watchIntervalSec: number | null };

function makeDs(rows: Row[]) {
  const queries: unknown[] = [];
  const ds = {
    getRepository: () => ({
      find: async (opts: unknown) => {
        queries.push(opts);
        return rows.map((r) => ({ ...r }));
      },
      findOne: async (opts: { where: { id: number } }) => {
        queries.push(opts);
        const row = rows.find((r) => r.id === opts.where.id);
        return row ? { ...row } : null;
      },
    }),
  } as unknown as DataSource;
  return { ds, queries };
}

/** injectQueue=false 时不注入队列，用于验证 onModuleInit 会自建 QUEUE_WATCH / QUEUE_WATCH_SCAN 队列 */
function makeService(rows: Row[], cfg: PlatformConfig = makeCfg(), injectQueue = true) {
  const { ds, queries } = makeDs(rows);
  const queue = injectQueue ? (new Queue(QUEUE_WATCH) as unknown as WatchQueue) : null;
  const scanQueue = injectQueue ? (new Queue(QUEUE_WATCH_SCAN) as unknown as WatchQueue) : null;
  return { svc: new WatchSchedulerService(ds, queue, cfg, scanQueue), queries };
}

/** 预置一条调度（老 API 遗留时 key 传摘要、不给 template）；默认落在 watch 队列 */
function seed(key: string, every: number, name = 'project-watch', template?: any) {
  // 默认 template 取「当前代码建出来的形状」：对账要把 opts 也算进「已最新」，夹具必须先自洽
  state.watch.set(key, { key, name, every, template: template ?? { data: {}, opts: MANAGED_OPTS } });
}

/** 预置一条落在扫描队列上的调度 */
function seedScan(key: string, every: number, name = 'wake-scan', template?: any) {
  state.scan.set(key, { key, name, every, template: template ?? { data: {}, opts: MANAGED_OPTS } });
}

/** 两个队列的调度总数（跨队列断言用；`state.schedulers` 只是 watch 队列的别名） */
const totalSchedulers = () => state.watch.size + state.scan.size;

const upsertIds = () => state.upserts.map((u) => u.id);
/** 调度实例的重试口径（与 api 触发同步同源常量）：断言里与 removeOn* 一起用 */
const RETRY_OPTS = { attempts: SVN_RETRY_ATTEMPTS, backoff: { type: 'exponential', delay: SVN_BACKOFF_DELAY_MS } };
const MANAGED_OPTS = { removeOnComplete: true, removeOnFail: 100, ...RETRY_OPTS };
const upsertEvery = (id: string) => {
  const u = state.upserts.filter((x) => x.id === id);
  return u.length === 1 ? Number(u[0].repeat.every) : undefined;
};

describe('WatchSchedulerService 对账', () => {
  beforeEach(() => {
    state.schedulers.clear();
    state.scan.clear();
    state.upserts.length = 0;
    state.removed.length = 0;
    state.removedOn.length = 0;
    state.closed = 0;
    state.created.length = 0;
  });

  it('首次对账：3 个项目 → 3 条 watch:1/2/3（every=间隔*1000）+ 1 条 watch-scan（every=10000）', async () => {
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }, { id: 2, watchIntervalSec: null }, { id: 3, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(upsertIds()).toEqual(['watch:1', 'watch:2', 'watch:3', 'watch-scan']);
    expect(state.upserts.map((u) => Number(u.repeat.every))).toEqual([60000, 60000, 60000, 10000]);
    expect(state.upserts.slice(0, 3).map((u) => u.template)).toEqual([
      { name: 'project-watch', data: { projectId: 1 }, opts: { removeOnComplete: true, removeOnFail: 100, ...RETRY_OPTS } },
      { name: 'project-watch', data: { projectId: 2 }, opts: { removeOnComplete: true, removeOnFail: 100, ...RETRY_OPTS } },
      { name: 'project-watch', data: { projectId: 3 }, opts: { removeOnComplete: true, removeOnFail: 100, ...RETRY_OPTS } },
    ]);
    expect(state.upserts[3].template).toEqual({
      name: 'wake-scan',
      data: {},
      opts: { removeOnComplete: true, removeOnFail: 100, ...RETRY_OPTS },
    });
    expect(state.removed).toHaveLength(0);
  });

  it('调度 template 带重试：attempts + 指数退避与 api 触发同步同口径（watch 路径不再一次失败即终态）', async () => {
    // 未设 attempts 时 bullmq 默认 1：任何一次瞬时失败（svn 抖动 / E155004 / DB 抖）都会立刻终态化，
    // 而调度器每个间隔照常投递下一轮 → 持续失败每 tick 刷一批 admin 告警。
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(state.upserts).toHaveLength(2); // watch:1 + watch-scan
    for (const u of state.upserts) {
      expect(u.template.opts).toMatchObject({
        attempts: SVN_RETRY_ATTEMPTS,
        backoff: { type: 'exponential', delay: SVN_BACKOFF_DELAY_MS },
      });
    }
  });

  it('同 id/同 name/同 every 但 template.opts 过期（本 commit 之前建过的调度）→ 对账必须覆盖修复', async () => {
    // 否则旧环境的 watch:<id> 会一直保持 attempts 未设(=1)，② 的重试等于没做。
    // 真实环境已实测：getJobSchedulers() 会回 template.opts，且同 id 强制 upsert 能改写它。
    seed('watch:1', 60000, 'project-watch', { data: { projectId: 1 }, opts: { removeOnComplete: true, removeOnFail: 100 } });
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(upsertIds()).toEqual(['watch:1', 'watch-scan']);
    expect(state.schedulers.get('watch:1')!.template.opts).toMatchObject(RETRY_OPTS);
  });

  it('opts 已最新 → 不产生无谓 upsert（重复对账仍然幂等）', async () => {
    seed('watch:1', 60000); // 默认夹具＝当前代码的形状
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    await svc.syncSchedules();
    expect(upsertIds()).toEqual(['watch-scan']); // watch:1 的 opts 与期望一致 → 跳过

    state.upserts.length = 0;
    await svc.syncSchedules();
    expect(upsertIds()).toEqual([]);
  });

  it('项目级间隔优先：项目 1 配 30 → every=30000；项目 2 未配 → 60000', async () => {
    const { svc } = makeService([{ id: 1, watchIntervalSec: 30 }, { id: 2, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(upsertIds()).toEqual(['watch:1', 'watch:2', 'watch-scan']);
    expect(upsertEvery('watch:1')).toBe(30000);
    expect(upsertEvery('watch:2')).toBe(60000);
  });

  it('项目级间隔低于下限（5s）→ 钳到 10000；空串环境变量渲染出的 0 → 回落 60000', async () => {
    const { svc } = makeService([{ id: 1, watchIntervalSec: 5 }, { id: 2, watchIntervalSec: Number('') }]);
    await svc.syncSchedules();

    expect(upsertEvery('watch:1')).toBe(10000);
    expect(upsertEvery('watch:2')).toBe(60000);
  });

  it('项目未配（NULL）时回落的是 cfg.watch.defaultIntervalSec（= KB_WATCH_INTERVAL_SEC），不是写死的常量 60', async () => {
    // N-2：原先 projectSchedule 用的是 `effectiveIntervalSec(watchIntervalSec)` 的**默认参数**
    // （常量 WATCH_DEFAULT_INTERVAL_SEC = 60），于是 cfg.watch.defaultIntervalSec 在生产代码里
    // **零读取方**——env 设 300，所有 watch_interval_sec IS NULL 的项目仍按 60s 轮询，
    // 而 deploy.md / DTO 注释 / design 配置表都写着「未配回落 KB_WATCH_INTERVAL_SEC」。
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }], makeCfg({ defaultIntervalSec: 300 }));
    await svc.syncSchedules();

    expect(upsertEvery('watch:1')).toBe(300000);
  });

  it('env 默认值同样受钳位与归一保护：0 / NaN（空串渲染）回落常量 60，不会产出 every=0 的非法调度', async () => {
    for (const bad of [0, Number(''), Number.NaN]) {
      const { svc } = makeService([{ id: 1, watchIntervalSec: null }], makeCfg({ defaultIntervalSec: bad }));
      await svc.syncSchedules();
      expect(upsertEvery('watch:1'), `defaultIntervalSec=${String(bad)}`).toBe(60000);
      state.upserts.length = 0;
      state.schedulers.clear();
    }
  });

  it('同 id 同 every 但 job 名/载荷已变（滚动重启后契约升级）→ 覆盖修复，不得判为已最新', async () => {
    // 上一版契约的残留：名字是旧的、载荷也少字段（T5 给 WatchJobData 加字段后的真实场景）。
    // 只比对 every 会把它当成「已最新」而永不修复，队列会一直产出旧载荷的 job。
    seed('watch:1', 60000, 'stale-watch', { data: { projectId: 1, legacy: true }, opts: {} });
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(upsertIds()).toEqual(['watch:1', 'watch-scan']);
    expect(state.schedulers.get('watch:1')!.name).toBe('project-watch');
    expect(state.schedulers.get('watch:1')!.template.data).toEqual({ projectId: 1 });
    expect(totalSchedulers()).toBe(2);
  });

  it('间隔变更 → 按同 id 覆盖，不产生第二条调度（真实 upsert 语义）', async () => {
    seed('watch:1', 60000);
    const { svc } = makeService([{ id: 1, watchIntervalSec: 30 }]);
    await svc.syncSchedules();

    expect(upsertEvery('watch:1')).toBe(30000);
    expect(totalSchedulers()).toBe(2);          // watch:1 + watch-scan，没有堆出第二条
    expect(state.schedulers.get('watch:1')!.every).toBe(30000);
  });

  it('项目删除 → 其调度被移除（以 DB 为准）', async () => {
    for (const id of [1, 2, 3]) seed(`watch:${id}`, 60000);
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }, { id: 3, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(state.removed).toEqual(['watch:2']);
    expect(upsertIds()).toEqual(['watch-scan']);     // 项目 1/3 间隔未变；scan 此前不存在故补建
    expect(state.schedulers.has('watch:2')).toBe(false);
  });

  it('老 API 遗留的 repeatable（key 是摘要、无 template）被按名字识别并清理，替换为按 jobId 的调度', async () => {
    seed('784b6d6fa206e481b9fdf09780d978b7', 60000, 'project-watch');
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(state.removed).toEqual(['784b6d6fa206e481b9fdf09780d978b7']);
    expect(upsertIds()).toEqual(['watch:1', 'watch-scan']);
    expect(totalSchedulers()).toBe(2);          // 遗留条目清掉后不重复
  });

  it('watch-scan 全局只有一个、不随项目数增长，且由 cfg.watch.wakeTickSec 驱动', async () => {
    const { svc } = makeService(
      Array.from({ length: 6 }, (_, i) => ({ id: i + 1, watchIntervalSec: null })),
      makeCfg({ wakeTickSec: 30 }),
    );
    await svc.syncSchedules();

    expect(upsertIds().filter((id) => id === 'watch-scan')).toEqual(['watch-scan']);
    expect(upsertEvery('watch-scan')).toBe(30000);

    state.upserts.length = 0;
    await svc.syncSchedules();                       // 再对账不得新增第二个 scan
    expect(upsertIds()).toEqual([]);
    expect(totalSchedulers()).toBe(7);
  });

  it('wake-scan 落在独立队列 QUEUE_WATCH_SCAN（不与项目轮共享 concurrency=1 的单槽）', async () => {
    // 缺陷 D：wake-scan 原先与 project-watch 同在 svn-watch（concurrency=1）。fg100 索引一轮
    // 24 分钟就把扫描 tick 饿死 40 分钟——hook 唤醒不提升、调度对账不执行（停用 20 分钟后
    // 调度仍在）。wake-scan 只做 Redis SCAN + 入队 + 对账，必须有自己的槽位。
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(state.upserts.map((u) => ({ id: u.id, queue: u.queue }))).toEqual([
      { id: 'watch:1', queue: QUEUE_WATCH },
      { id: 'watch-scan', queue: QUEUE_WATCH_SCAN },
    ]);
  });

  it('老部署遗留在 watch 队列上的 wake-scan 调度 → 对账移除（避免两个队列各扫一遍）', async () => {
    seed('watch-scan', 10000, 'wake-scan');            // 升级前的遗留：扫描调度建在 svn-watch 上
    const { svc } = makeService([]);
    await svc.syncSchedules();

    expect(state.removedOn).toContainEqual({ id: 'watch-scan', queue: QUEUE_WATCH });
    expect(state.scan.has('watch-scan')).toBe(true);   // 新位置照常建立
  });

  it('wakeTickSec 被空串环境变量渲染成 0 → 回落 WATCH_WAKE_TICK_SEC，不产生 every=0 的非法调度', async () => {
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }], makeCfg({ wakeTickSec: Number('') }));
    await svc.syncSchedules();

    expect(upsertEvery('watch-scan')).toBe(10000);
  });

  it('重复对账幂等：第二次不产生任何 upsert/remove', async () => {
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }, { id: 2, watchIntervalSec: 30 }]);
    await svc.syncSchedules();
    expect(state.upserts).toHaveLength(3);

    state.upserts.length = 0;
    state.removed.length = 0;
    await svc.syncSchedules();

    expect(state.upserts).toHaveLength(0);
    expect(state.removed).toHaveLength(0);
  });

  it('重入守卫：并发两次对账只落一轮 upsert，不重复建立', async () => {
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }, { id: 2, watchIntervalSec: null }]);
    await Promise.all([svc.syncSchedules(), svc.syncSchedules()]);

    expect(upsertIds()).toEqual(['watch:1', 'watch:2', 'watch-scan']);
  });

  it('作用域安全：非 watch 受管的调度不被动到', async () => {
    seed('other:1', 60000, 'other');
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    await svc.syncSchedules();

    expect(state.removed).toHaveLength(0);
    expect(state.schedulers.has('other:1')).toBe(true);
  });

  it('每轮对账都按 DB 重新计算（不缓存内存态）：DB 行变化后无需重启即生效', async () => {
    const rows: Row[] = [{ id: 1, watchIntervalSec: null }];
    const { ds, queries } = makeDs(rows);
    const svc = new WatchSchedulerService(
      ds,
      new Queue(QUEUE_WATCH) as unknown as WatchQueue,
      makeCfg(),
      new Queue(QUEUE_WATCH_SCAN) as unknown as WatchQueue,
    );

    await svc.syncSchedules();
    rows.push({ id: 2, watchIntervalSec: null });
    await svc.syncSchedules();

    expect(upsertIds()).toEqual(['watch:1', 'watch-scan', 'watch:2']);
    expect(queries).toHaveLength(2);
  });

  it('无项目时仍建 watch-scan（不因项目为空而漏建）', async () => {
    const { svc } = makeService([]);
    await svc.syncSchedules();

    expect(upsertIds()).toEqual(['watch-scan']);
  });

  it('reconcileAll：对账查询只取未停用行（where.disabledAt 是 IsNull 判定）', async () => {
    // ⚠ 本文件的 makeDs.find 是**不透传 where** 的假实现：它只把 opts 记进 queries、无条件回全表行。
    // 所以「过滤」只能断言在**查询契约**上：服务确实向 DB 要了「仅未停用」这一条约束。
    const { svc, queries } = makeService([{ id: 4, watchIntervalSec: null }]);
    await svc.syncSchedules();
    const findOpts = queries[0] as { where?: { disabledAt?: { type?: string } } };
    expect(findOpts.where?.disabledAt?.type).toBe('isNull');
  });

  it('reconcileAll：DB 不再返回的（含已停用）项目，其既有 watch:<id> 调度被 removeJobScheduler 撤销', async () => {
    const { svc } = makeService([{ id: 4, watchIntervalSec: null }]);   // 只回启用行 = 过滤后的期望集合
    seed('watch:4', 60_000);                                            // 4 号在期望集合里 → 保留
    seed('watch:6', 60_000);                                            // 6 号已停用 → 不在期望集合里 → 撤销
    await svc.syncSchedules();
    expect(state.removed).toContain('watch:6');
    expect(state.removed).not.toContain('watch:4');
    expect(state.removed).not.toContain('watch-scan');          // 全局唤醒扫描不在项目维度上，恒被保留
    expect(upsertIds()).toContain('watch-scan');                // 正向钉子：扫描调度仍被 upsert（它不是「被误过滤掉」）
  });

  it('reconcileProject：单项目对账也只取未停用行', async () => {
    const { svc, queries } = makeService([{ id: 4, watchIntervalSec: null }]);
    await svc.syncProjectSchedule(4);
    const findOneOpts = queries[0] as { where?: { disabledAt?: { type?: string } } };
    expect(findOneOpts.where?.disabledAt?.type).toBe('isNull');
  });

  it('恢复自愈：项目重新启用后，同一实例的下一轮对账就重新 upsert 出它的调度（无需重启 worker）', async () => {
    // 停用的「真正撤销」靠对账删掉 watch:<id>；那么恢复就必须靠**同一套对账**把它建回来，
    // 否则「恢复后自动恢复轮询」就退化成「必须重启 worker」，而重启是运维动作、不是自愈。
    // 两轮跑在同一个 svc 实例上：没有重启语义，唯一的差别只是 DB 查询结果里 6 号又出现了。
    // `rows` 交的是**数组引用本身**（不是 rows.map 的结果）：本文件 makeDs.find 每次调用都重读它，
    // 所以两轮之间就地 push 就等于「管理端恢复了该项目」。
    const rows: Row[] = [{ id: 4, watchIntervalSec: null }];
    const { svc } = makeService(rows);
    seed('watch:6', 60_000);                              // 已停用项目遗留的调度

    await svc.syncSchedules();
    expect(state.removed).toContain('watch:6');           // 第一轮：6 号不在期望集合里 → 撤销
    expect(upsertIds()).not.toContain('watch:6');         // 且绝不 upsert（它压根不在 desired 里）

    state.upserts.length = 0;                             // 只留第二轮的结果给最终断言
    rows.push({ id: 6, watchIntervalSec: 60 });           // 恢复：6 号重新回到查询结果里（该列单位是**秒**，60 → every=60000）
    await svc.syncSchedules();
    expect(upsertIds()).toContain('watch:6');             // 第二轮：同一个实例上自动恢复轮询
    expect(upsertEvery('watch:6')).toBe(60000);           // 恢复后按 DB 的间隔重建，不是沿用某个内存里的旧值
    expect(state.schedulers.has('watch:6')).toBe(true);
  });
});

describe('WatchSchedulerService 生命周期与单项目重建', () => {
  beforeEach(() => {
    state.schedulers.clear();
    state.scan.clear();
    state.upserts.length = 0;
    state.removed.length = 0;
    state.removedOn.length = 0;
    state.closed = 0;
    state.created.length = 0;
  });

  it('onModuleInit 自建 QUEUE_WATCH 与 QUEUE_WATCH_SCAN 两条队列（连接取自 cfg.redis）并完成首次对账', async () => {
    const cfg = makeCfg();
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }], cfg, false);
    await svc.onModuleInit();

    expect(state.created).toHaveLength(2);
    expect(state.created.map((c) => c.name)).toEqual([QUEUE_WATCH, QUEUE_WATCH_SCAN]);
    for (const c of state.created) expect(c.opts).toEqual({ connection: cfg.redis });
    expect(upsertIds()).toEqual(['watch:1', 'watch-scan']);
  });

  it('已注入队列时 onModuleInit 复用注入实例、不另建队列', async () => {
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    const baseline = state.created.length;   // 测试自身 new Queue 的那一次不算
    await svc.onModuleInit();

    expect(state.created).toHaveLength(baseline);
    expect(upsertIds()).toEqual(['watch:1', 'watch-scan']);
  });

  it('onModuleDestroy 关闭两条队列', async () => {
    const { svc } = makeService([], makeCfg(), false);
    await svc.onModuleInit();
    await svc.onModuleDestroy();

    expect(state.closed).toBe(2);
  });

  it('syncProjectSchedule：改间隔后只覆盖该项目，其他项目不动', async () => {
    seed('watch:1', 60000);
    seed('watch:2', 60000);
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }, { id: 2, watchIntervalSec: 45 }]);
    await svc.syncProjectSchedule(2);

    expect(upsertIds()).toEqual(['watch:2']);
    expect(upsertEvery('watch:2')).toBe(45000);
    expect(state.removed).toHaveLength(0);
    expect(state.schedulers.get('watch:1')!.every).toBe(60000);
  });

  it('syncProjectSchedule：项目已删除 → 移除其残留调度', async () => {
    seed('watch:9', 60000);
    const { svc } = makeService([{ id: 1, watchIntervalSec: null }]);
    await svc.syncProjectSchedule(9);

    expect(state.removed).toEqual(['watch:9']);
    expect(state.upserts).toHaveLength(0);
  });
});

/**
 * N-1 回归防线：`syncProjectSchedule` 曾号称「管理端改间隔后调用」，而**全仓唯一调用点是
 * `WatchWorkerService.onModuleInit`** —— 既没有周期对账，api 侧也没有 `QUEUE_WATCH` 通道。
 * 后果是两件都不报错的静默失效：
 *   ① `PATCH /admin/projects/:id { watchIntervalSec }` 写库并回显新值，但 BullMQ 的 `every` 不变
 *      ⇒ 改间隔在 worker 重启前完全无效（delta spec「间隔项目级可配」的 SHALL 实际未达成）；
 *   ② 新建项目在 worker 重启前既无轮询也无 hook（create 无 hookToken 入口）⇒ 对监听完全隐形。
 *
 * 修法是让既有的 wake-scan tick 顺手做一次全量对账（worker 内自愈，不需要 api→队列新通道）。
 * 因此本组用例**必须**从 `runWakeScan()` 这个入口出发、但对账结果断言在**假队列的真实状态**上
 * （`state.schedulers`）——断言「某个 mock 被调用过」证明不了「调度真的被重建」。
 */
describe('wake-scan tick 的调度自愈（N-1：改间隔 / 新建项目无需重启 worker）', () => {
  beforeEach(() => {
    state.schedulers.clear();
    state.scan.clear();
    state.upserts.length = 0;
    state.removed.length = 0;
    state.removedOn.length = 0;
    state.closed = 0;
    state.created.length = 0;
  });

  /** 无唤醒键的最小 Redis 假实现：本组用例只关心 tick 末的调度对账 */
  const idleRedis = {
    scan: async () => ['0', []] as [string, string[]],
    del: async () => 0,
  };

  /** 装配「真实调度器 + 真实处理器」：对账分别在 watch / scan 两条队列上落调度 */
  function makeTick(rows: Row[]) {
    const { ds } = makeDs(rows);
    const queue = new Queue(QUEUE_WATCH) as unknown as WatchQueue;
    const scanQueue = new Queue(QUEUE_WATCH_SCAN) as unknown as WatchQueue;
    const cfg = makeCfg();
    const scheduler = new WatchSchedulerService(ds, queue, cfg, scanQueue);
    const processor = new WatchProcessor({
      ds,
      svn: {} as never,
      sync: { process: async () => undefined },
      queue: queue as never,
      watchQueue: queue,
      redis: idleRedis,
      cfg,
      scheduler,
    });
    return { processor, scheduler };
  }

  it('管理端改了间隔 → 下一轮 wake-scan tick 就按 DB 重建 every（此前只有重启 worker 才生效）', async () => {
    seed('watch:1', 60000);
    const { processor } = makeTick([{ id: 1, watchIntervalSec: 30 }]);

    await processor.runWakeScan();

    expect(state.schedulers.get('watch:1')!.every).toBe(30000);
    expect(upsertEvery('watch:1')).toBe(30000);
  });

  it('新建项目 → 下一轮 wake-scan tick 就出现它的调度（此前该项目对监听完全隐形）', async () => {
    const rows: Row[] = [{ id: 1, watchIntervalSec: null }];
    const first = makeTick(rows);
    await first.scheduler.syncSchedules();               // 建项目 1 的调度（此刻项目 2 还不存在）
    expect(state.schedulers.has('watch:2')).toBe(false);

    rows.push({ id: 2, watchIntervalSec: null });        // 管理端新建项目 2
    await first.processor.runWakeScan();                 // 下一个 tick

    expect(state.schedulers.has('watch:2')).toBe(true);
    expect(state.schedulers.get('watch:2')!.every).toBe(60000);
  });

  it('未注入调度器（单测/自定义装配）→ tick 照常跑完，不得因此抛错', async () => {
    const { ds } = makeDs([]);
    const queue = new Queue(QUEUE_WATCH) as unknown as WatchQueue;
    const processor = new WatchProcessor({
      ds,
      svn: {} as never,
      sync: { process: async () => undefined },
      queue: queue as never,
      watchQueue: queue,
      redis: idleRedis,
      cfg: makeCfg(),
    });

    await expect(processor.runWakeScan()).resolves.toBe(0);
  });
});
