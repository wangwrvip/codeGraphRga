import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { IsNull, type DataSource } from 'typeorm';
import { DATA_SOURCE, ProjectEntity } from '@kb/db';
import {
  QUEUE_WATCH,
  QUEUE_WATCH_SCAN,
  SVN_BACKOFF_DELAY_MS,
  SVN_RETRY_ATTEMPTS,
  WATCH_WAKE_TICK_SEC,
  watchJobId,
  watchScanJobId,
  type PlatformConfig,
  type WatchJobData,
  type WatchScanJobData,
} from '@kb/shared';
import { effectiveIntervalSec } from './cursor';

/**
 * watch 调度器：把「哪些项目要轮询、间隔多少」对账成 BullMQ 的 Job Scheduler。
 *
 * 单一事实来源是 DB（projects.watch_interval_sec）——不维护内存态：每次对账都按 DB 重新算期望集合，
 * 与队列现状比对（删掉不再期望的、覆盖间隔变了的），因此崩溃重启、管理端改配置、项目增删都能自愈。
 *
 * **两条队列**（缺陷 D）：项目轮在 `QUEUE_WATCH`（concurrency=1，串行保证不与索引抢带宽），
 * 唤醒扫描在 `QUEUE_WATCH_SCAN`（也是 concurrency=1，但独立槽位）。wake-scan 只做 Redis SCAN +
 * 入队 + 对账，必须每 tick 都跑得到；若与项目轮同队列，一个大仓库的 20+ 分钟索引就会把 hook
 * 唤醒与调度对账一起饿死（fg100 实测扫描 tick 压了 40 分钟）。对账时**分别**比对两条队列：
 * watch 队列的受管范围包含历史遗留的 wake-scan 调度（升级后会从旧队列移除，避免双扫描）。
 *
 * 为什么统一用 Job Scheduler 口径（upsertJobScheduler/getJobSchedulers/removeJobScheduler）：
 * 老 API 已 @deprecated（v6 移除），且承载不了 `watch:<id>` 这套命名——不传 `repeat.key` 时
 * `getRepeatableJobs()` 回的 `key` 是 md5 摘要、条目里没有 `id`，无法判断某条 repeatable 属于哪个项目；
 * 显式传 `repeat.key = 'watch:1'` 又会在写入 repeat key 之后抛 `Custom Id cannot contain :`，
 * 留下孤儿条目。schedulerId 天然就是 `watch:1`：upsert 幂等、按 id 覆盖、间隔变更原地生效。
 * 另外 getJobSchedulers 也能列出老 API 建的 repeatable（key=md5、无 template），
 * 因此老部署的遗留调度会被对账按 job 名识别并清理（见 reconcile 的受管范围）。
 *
 * 注意：单轮扫描的项目数上限（limitProjects）不在这里用——它属于 T5 的扫描链路，
 * 调度器只负责「建立/重建调度」。
 */

type WatchQueue = Queue<WatchJobData | WatchScanJobData>;

const PROJECT_WATCH_JOB_NAME = 'project-watch';
const SCAN_JOB_NAME = 'wake-scan';

/** 期望中的调度：schedulerId → (job 名, 载荷, 间隔) */
interface DesiredSchedule {
  name: string;
  data: WatchJobData | WatchScanJobData;
  everyMs: number;
}

/** getJobSchedulers() 条目里我们用到的字段（老 repeatable 没有 template，故其余字段全部可选） */
interface SchedulerLike {
  key: string;
  name?: string | null;
  every?: number | string | null;
  template?: { opts?: unknown } | null;
}

/**
 * 调度实例的 job 选项（对账要比对它、upsert 也用它，单一来源）。
 *
 * 重试口径与 api 触发同步一致（`sync-queue.service.ts` 用同一对常量）：不设 attempts 时 bullmq
 * 默认 1，任何一次瞬时失败（svn 抖动 / E155004 / DB 抖动）都会立刻终态化，而调度器每个间隔照常
 * 投递下一轮 → 持续失败会每 tick 刷一批 admin 告警。
 */
const SCHEDULE_JOB_OPTS = {
  removeOnComplete: true,   // 调度的每次执行实例不保留
  removeOnFail: 100,        // 失败实例留 100 条供排查
  attempts: SVN_RETRY_ATTEMPTS,
  backoff: { type: 'exponential', delay: SVN_BACKOFF_DELAY_MS },
} as const;

/**
 * 只比对**我们管理的** opts 字段（attempts / removeOn* / backoff）：
 * 真机实测 getJobSchedulers() 回的 template.opts 就是这四项（键序不同、backoff 内层键序也不同），
 * 而多比对未知字段会让每次对账都误判「契约变了」→ 每轮无谓 upsert。
 */
function sameManagedOpts(existing: unknown): boolean {
  if (!existing || typeof existing !== 'object') return false;   // 老 repeatable/老 opts：一律按过期覆盖
  const got = existing as { attempts?: unknown; removeOnComplete?: unknown; removeOnFail?: unknown; backoff?: { type?: unknown; delay?: unknown } };
  const num = (v: unknown): number | null => {
    const n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  };
  return (
    num(got.attempts) === SCHEDULE_JOB_OPTS.attempts &&
    got.removeOnComplete === SCHEDULE_JOB_OPTS.removeOnComplete &&
    num(got.removeOnFail) === SCHEDULE_JOB_OPTS.removeOnFail &&
    got.backoff?.type === SCHEDULE_JOB_OPTS.backoff.type &&
    num(got.backoff?.delay) === SCHEDULE_JOB_OPTS.backoff.delay
  );
}

/** 是否为 watcher 自己建的 job 名（老 repeatable 的 key 是摘要，只能靠名字识别归属） */
function isWatchJobName(name: string | null | undefined): boolean {
  return name === PROJECT_WATCH_JOB_NAME || name === SCAN_JOB_NAME;
}

@Injectable()
export class WatchSchedulerService implements OnModuleInit, OnModuleDestroy {
  private queue: WatchQueue | null;
  /** 唤醒扫描的独立队列（缺陷 D）；未注入时 onModuleInit 自建 */
  private scanQueue: WatchQueue | null;
  /** 重入守卫：onModuleInit 与管理端重建可能并发触发，串行化避免对同一 scheduler 反复增删 */
  private chain: Promise<void> = Promise.resolve();

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    queue: WatchQueue | null,
    private readonly cfg: PlatformConfig,
    scanQueue: WatchQueue | null = null,
  ) {
    this.queue = queue;
    this.scanQueue = scanQueue;
  }

  async onModuleInit(): Promise<void> {
    // 未注入时（Nest 直接提供本服务）自建队列；注入场景（单测/自定义 provider）复用传入实例
    this.queue ??= new Queue<WatchJobData | WatchScanJobData>(QUEUE_WATCH, { connection: this.cfg.redis });
    this.scanQueue ??= new Queue<WatchJobData | WatchScanJobData>(QUEUE_WATCH_SCAN, { connection: this.cfg.redis });
    await this.syncSchedules();
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    await this.scanQueue?.close();
  }

  /** 全量对账：为每个项目建/更新调度，删除多余项（项目已删或已移出受管范围） */
  async syncSchedules(): Promise<void> {
    return this.serialize(() => this.reconcileAll());
  }

  /**
   * 单项目重建：项目已删时清理其残留调度，否则按 DB 重建这一条。
   *
   * ⚠ 生产路径**不经过这里**（N-1 更正）：管理端改间隔与新建项目都由 worker 自己收敛——
   * `WatchWorkerService.onModuleInit` 一次 + 每轮 wake-scan tick 末的 `syncSchedules()` 一次
   * （见 watch.processor.ts 的 `WatchScheduleReconciler`）。原因是不需要 api→队列通道：
   * 队列现状的唯一事实来源是 DB，全量对账本就幂等，让既有 tick 搭车即可自愈。
   *
   * 本方法保留给「调用方已经知道是哪一个项目、不想付全量对账成本」的场景；
   * 它**不得**被当成生产链路的必经点——写成那样就又回到「没有调用者 ⇒ 静默不生效」的老路。
   */
  async syncProjectSchedule(projectId: number): Promise<void> {
    return this.serialize(() => this.reconcileProject(projectId));
  }

  private get q(): WatchQueue {
    if (!this.queue) throw new Error('watch 队列未初始化：请先调用 onModuleInit 或注入队列实例');
    return this.queue;
  }

  private get scanQ(): WatchQueue {
    if (!this.scanQueue) throw new Error('watch-scan 队列未初始化：请先调用 onModuleInit 或注入队列实例');
    return this.scanQueue;
  }

  private async reconcileAll(): Promise<void> {
    const rows = await this.ds.getRepository(ProjectEntity).find({
      // project-disable：停用项目不参与轮询。过滤掉即「真正撤销」——reconcile 第 1 步会把
      // desired 中缺失的 managed scheduler 按 key removeJobScheduler 掉（不是「跑了再跳过」）。
      where: { disabledAt: IsNull() },
      select: { id: true, watchIntervalSec: true },
      order: { id: 'ASC' },
    });

    const desired = new Map<string, DesiredSchedule>();
    for (const row of rows) {
      desired.set(watchJobId(row.id), this.projectSchedule(row.id, row.watchIntervalSec));
    }

    // 项目轮只落在 watch 队列。受管范围仍按 job 名（含老 API 遗留的摘要 key）——历史遗留的
    // wake-scan 调度也在这里被删掉：它已迁到独立队列，留着会让两个队列各扫一遍。
    await this.reconcile(this.q, desired, (s) => isWatchJobName(s.name));

    // 唤醒扫描落在独立队列（缺陷 D）：不与项目轮共享 concurrency=1 的单槽。
    const scanDesired = new Map<string, DesiredSchedule>([[watchScanJobId(), this.scanSchedule()]]);
    await this.reconcile(this.scanQ, scanDesired, (s) => s.name === SCAN_JOB_NAME);
  }

  private async reconcileProject(projectId: number): Promise<void> {
    const schedulerId = watchJobId(projectId);
    const row = await this.ds.getRepository(ProjectEntity).findOne({
      where: { id: projectId, disabledAt: IsNull() },
      select: { id: true, watchIntervalSec: true },
    });

    const desired = new Map<string, DesiredSchedule>();
    if (row) desired.set(schedulerId, this.projectSchedule(row.id, row.watchIntervalSec));

    // 只受管这一个项目的调度：单项目重建不得顺手删掉其他项目
    await this.reconcile(this.q, desired, (s) => s.key === schedulerId);
  }

  private async reconcile(
    queue: WatchQueue,
    desired: Map<string, DesiredSchedule>,
    isManaged: (s: SchedulerLike) => boolean,
  ): Promise<void> {
    const current = (await queue.getJobSchedulers()) as unknown as SchedulerLike[];

    // 1) 差集删除：受管且不再期望（项目被删/移出范围）→ 按 key 移除
    for (const exist of current) {
      if (!isManaged(exist)) continue;
      if (desired.has(exist.key)) continue;
      await queue.removeJobScheduler(exist.key);
    }

    // 2) 覆盖/新建：缺的建、契约变了的按同 id 覆盖（upsertJobScheduler 原地更新，不会堆出第二条）
    //    比对必须同时含 name 与 every：只比 every 会把「同 id 同间隔但 job 名/载荷已升级」的旧调度
    //    判成已最新而永不修复（T5 给 WatchJobData 加字段后滚动重启，队列会一直产出旧载荷的 job）
    //    还要比 template.opts：否则「本 commit 之前建过的调度」会一直保持旧 opts（例如 attempts 未设 = 1），
    //    重试策略在不碰配置的环境里等于没生效。真实环境实测：getJobSchedulers() 会回 template.opts，
    //    且同 id 强制 upsert 能改写它（不是 API 限制）。
    for (const [id, want] of desired) {
      const exist = current.find((s) => s.key === id);
      if (exist && exist.name === want.name && toMs(exist.every) === want.everyMs && sameManagedOpts(exist.template?.opts)) continue;
      await queue.upsertJobScheduler(id, { every: want.everyMs }, {
        name: want.name,
        data: want.data,
        opts: SCHEDULE_JOB_OPTS,
      });
    }
  }

  private projectSchedule(projectId: number, watchIntervalSec: number | null | undefined): DesiredSchedule {
    return {
      name: PROJECT_WATCH_JOB_NAME,
      data: { projectId },
      // 回落值必须显式传 cfg 的全局默认（N-2）：省略第二个参数会落到 `effectiveIntervalSec` 的
      // **默认参数**——常量 60，于是 `KB_WATCH_INTERVAL_SEC` 在生产代码里零读取方，
      // env 设 300 而所有 watch_interval_sec IS NULL 的项目仍按 60s 轮询，且没有任何报错。
      // `effectiveIntervalSec` 自己会归一非法回落值（0 / NaN / 非正数 → 常量），故不必在这里再判一次。
      everyMs: effectiveIntervalSec(watchIntervalSec, this.cfg.watch.defaultIntervalSec) * 1000,
    };
  }

  private scanSchedule(): DesiredSchedule {
    // 唤醒扫描是全局单例：hook 唤醒与兜底轮询都靠它；空串配置回落到常量而非 60s
    return {
      name: SCAN_JOB_NAME,
      data: {},
      everyMs: effectiveIntervalSec(this.cfg.watch.wakeTickSec, WATCH_WAKE_TICK_SEC) * 1000,
    };
  }

  /** 串行化入口：后一次对账排在前一次之后跑，天然复用前一次的结果（不会重复建立） */
  private serialize(run: () => Promise<void>): Promise<void> {
    const next = this.chain.then(run, run);
    // 前一次失败不阻断后续对账；本次失败仍抛出给调用方
    this.chain = next.catch(() => undefined);
    return next;
  }
}

/** every 归一为毫秒数：redis 回读可能是字符串，缺失/非法一律当作「对不上」触发覆盖 */
function toMs(every: number | string | null | undefined): number {
  const n = typeof every === 'string' ? Number(every) : every;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : Number.NaN;
}
