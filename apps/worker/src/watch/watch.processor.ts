import type { Job, Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import {
  HOOK_WAKE_KEY_PREFIX,
  SVN_PROJECT_LOCK_KEY,
  SVN_TIMEOUT_MS,
  impactJobId,
  loadPlatformConfig,
  logInfo,
  logWarn,
  watchJobId,
  type ImpactJobData,
  type PlatformConfig,
  type SvnSyncJobData,
  type WatchJobData,
  type WatchScanJobData,
} from '@kb/shared';
import type { SvnClient } from '@kb/svn-client';
import { limitProjects } from './cursor';
import { writeAudit } from '../sync/audit';
import type { SyncRunOptions } from '../sync/svn-sync.processor';

/**
 * 提交监听的编排层：把 T3 的调度（何时扫）与 change 2 的同步管道（怎么扫）串起来。
 *
 * 职责刻意收窄，避免出现第二份同步管道：
 * - svn update/checkout、增量索引、commits upsert、游标推进全部复用 SvnSyncProcessor；
 * - 本类只做四件事：并发互斥（status + 会话级咨询锁）、批次发现（游标区间 → commits）、
 *   向下游投递 impact job、把「跳过」与「批次」写进 sync_events 审计。
 * - 失败不做终态化（不写 projects.status / 不发站内信）：那是 watch-worker 的 on('failed') 的职责。
 *   在这里终态化会把「还在重试」的失败误报成最终失败。
 */

/** 单项目一轮的结果：本批新增 revision（升序）；未推进则为空批次 */
export interface WatchRoundResult {
  revisions: number[];
  batchId: string | null;
}

/** watch 队列载荷（与 T3 调度器的 WatchQueue 同型，两处必须是同一条队列） */
export type WatchQueue = Queue<WatchJobData | WatchScanJobData>;

/** pg_advisory_lock 的两参命名空间键：与队列路径（svn-sync.processor）共用同一把锁
 *  （单一定义在 shared 的 SVN_PROJECT_LOCK_KEY）——两处各自硬编码必然漂移，漂移即失去互斥。 */
export const DEFAULT_WATCH_LOCK_KEY = SVN_PROJECT_LOCK_KEY;

/**
 * 单项目一轮的**租约时长**：与 watch worker 的 `lockDuration` 同源（同一常量，避免两处漂移）。
 * `projects.status='syncing'` 超过这个时长仍未被任何人收尾 ⇒ 持有者已死（进程被杀 / 线程卡死），
 * 守卫此时必须放手（D1②），否则一次中途死亡就让该项目的 watch 路径永久死亡。
 */
export const WATCH_LOCK_DURATION_MS = SVN_TIMEOUT_MS + 60_000;

/** 唤醒扫描 job 名：必须与 T3 调度器（watch-scheduler.service.ts）的 SCAN_JOB_NAME 逐字一致 */
export const WAKE_SCAN_JOB_NAME = 'wake-scan';
/** 单项目 watch job 名：同上，与 T3 调度器的 PROJECT_WATCH_JOB_NAME 一致 */
export const PROJECT_WATCH_JOB_NAME = 'project-watch';
/** 影响面 job 名（载荷 ImpactJobData） */
export const IMPACT_JOB_NAME = 'impact';

/** SCAN 每页条数：唤醒键数量与项目数同量级，100 足够一趟取完 */
const WAKE_SCAN_PAGE = 100;

/** runWakeScan 需要的 Redis 能力（ioredis 实例结构上满足；单测传 fake 实现） */
export interface WakeRedis {
  scan(
    cursor: string,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number,
  ): Promise<[cursor: string, elements: string[]]>;
  del(...keys: string[]): Promise<number>;
}

/** 同步管道的最小契约：生产传 SvnSyncProcessor 实例 */
export interface WatchSyncRunner {
  /** 第二个参数显式声明游标归属与执行权归属——watch 是 last_synced_rev 的唯一所有者，
   *  且锁已在 runProjectWatch 持有（见 SvnSyncProcessor.SyncRunOptions） */
  process(job: Job<SvnSyncJobData>, opts?: SyncRunOptions): Promise<void>;
}

/**
 * 调度对账的最小契约：生产传 `WatchSchedulerService` 实例（N-1）。
 *
 * 为什么由 wake-scan tick 顺手做，而不是 api 在 PATCH/create 之后发信号：
 * 队列现状的唯一事实来源是 DB，而**对账本身已经是幂等的全量比对**（`syncSchedules()`）。
 * 让既有的、每 `KB_WATCH_WAKE_TICK_SEC`（默认 10s）就跑一次的 tick 带上它，一次覆盖
 * 「管理端改了间隔」与「新建了项目」两种情形，且**不需要 api→worker 的新通道**、
 * 不需要 api 持有队列连接；worker 崩溃重启、漏掉某轮 tick 也都能自愈。
 */
export interface WatchScheduleReconciler {
  syncSchedules(): Promise<void>;
}

export interface WatchDeps {
  ds: DataSource;
  svn: SvnClient;
  sync: WatchSyncRunner;
  /** 影响面队列（投递 impact job）——字段名沿用 T5 简报 */
  queue: Queue<ImpactJobData>;
  /**
   * watch 队列：唤醒键要提升成 watch-now job 交给本队列，才能每个项目单独持有自己的 job 锁；
   * 若在 wake-scan 里串行直跑，多项目时单条 job 时长会超过 lockDuration 而变成 stalled。
   */
  watchQueue: WatchQueue;
  /** pg_advisory_lock 第一参数，默认 DEFAULT_WATCH_LOCK_KEY */
  lockKey?: number;
  /** 唤醒键读写连接；生产由 WatchWorkerService 注入并负责关闭。缺失时 runWakeScan 直接报错（不静默关掉唤醒路径） */
  redis?: WakeRedis;
  /** 平台配置；缺失时按部署环境读一次 */
  cfg?: PlatformConfig;
  /**
   * 调度对账器（N-1）：注入后每轮 wake-scan tick 末做一次全量调度对账。
   * 缺失时跳过（单测/自定义装配），不因此报错——对账只在生产装配里由 WatchWorkerService 提供。
   */
  scheduler?: WatchScheduleReconciler;
}

const emptyRound = (): WatchRoundResult => ({ revisions: [], batchId: null });
const wakeKeyOf = (projectId: number): string => `${HOOK_WAKE_KEY_PREFIX}${projectId}`;

export class WatchProcessor {
  private readonly ds: DataSource;
  private readonly sync: WatchSyncRunner;
  private readonly queue: Queue<ImpactJobData>;
  private readonly watchQueue: WatchQueue;
  /**
   * 本任务的编排全部走 sync.process（change 2 管道），因此处理器自身不直接调用 svn；
   * 仍按 T5 接口契约保留可注入，后续任务要 svn 元信息时直接从装配处取，不必再改一次构造。
   */
  private readonly svn: SvnClient;
  private readonly lockKey: number;
  private readonly cfg: PlatformConfig;
  private readonly redis: WakeRedis | null;
  private readonly scheduler: WatchScheduleReconciler | null;

  constructor(deps: WatchDeps) {
    this.ds = deps.ds;
    this.svn = deps.svn;
    this.sync = deps.sync;
    this.queue = deps.queue;
    this.watchQueue = deps.watchQueue;
    this.lockKey = deps.lockKey ?? DEFAULT_WATCH_LOCK_KEY;
    this.cfg = deps.cfg ?? loadPlatformConfig(process.cwd());
    this.redis = deps.redis ?? null;
    this.scheduler = deps.scheduler ?? null;
  }

  /**
   * 单项目一轮：返回本批新增 revision 列表（升序），未推进则返回 []。
   *
   * 编排：状态互斥 → 咨询锁 → 复用同步管道 → 读回游标 → 取区间 → 投递 impact。
   * 同步管道抛错时原样上抛（交给 BullMQ 重试/终态），但咨询锁一定释放。
   */
  async runProjectWatch(projectId: number): Promise<WatchRoundResult> {
    const repo = this.ds.getRepository(ProjectEntity);
    const project = await repo.findOne({
      where: { id: projectId },
      select: { id: true, status: true, lastSyncedRev: true, updatedAt: true, disabledAt: true },
    });
    if (!project) throw new Error(`项目 ${projectId} 不存在，无法执行提交监听`);

    // ⓪ project-disable 闸门：位置在 syncing 守卫**之前**、咨询锁**之前**。
    //    为什么不可省（调度移除只省成本，正确性靠这里）：① 撤调度与在途 job 之间有窗口，
    //    已入队的 project-watch/watch-now 仍会跑；② hook 唤醒的项目 id 来自 Redis 键，永不经 DB 过滤；
    //    ③ 运维手改 DB 或局部回滚调度时。三条都退化为「一次空轮 + 一条 skip 审计」。
    //    为什么返回空轮而不是抛错：抛错会走 on('failed') 的终态化（置 status=error + 给 admin 告警），
    //    把「正常停用」误报成故障。为什么在守卫之前：停用项目不再刷 already-syncing/takeover 噪声。
    //    为什么在咨询锁之前：停用项目根本不需要互斥——去拿锁等于白白占一条独占连接，
    //    还会把该项目的锁竞争推进到 pg 侧；闸门放在锁前，停用路径就完全不碰数据库连接。
    if (project.disabledAt) {
      await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'skip', skip: 'disabled' });
      return emptyRound();
    }

    // ① 同步管道自己会把 status 置 syncing；已在同步中就跳过，不必再排队等锁。
    //    但**必须有基于时间的过期接管**：进程在 svn update 与终态回写之间被杀（或同步线程卡死）时
    //    status 就永远停在 syncing，此后每一轮（含 BullMQ 的 stalled 重试）都命中同一守卫 →
    //    该项目的 watch 路径**永久死亡**，而且只写 info 跳过审计（不触发任何终态告警，完全静默）。
    //    超过租约即视为陈旧：不再跳过，把真互斥交给下面的会话级咨询锁（同进程/跨进程都拦得住）。
    const staleMs = project.updatedAt instanceof Date ? Date.now() - project.updatedAt.getTime() : Number.POSITIVE_INFINITY;
    const stalled = !(staleMs < WATCH_LOCK_DURATION_MS);
    if (project.status === 'syncing' && !stalled) {
      await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'skip', skip: 'already-syncing' });
      return emptyRound();
    }
    if (project.status === 'syncing') {
      await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'takeover', skip: 'stale-syncing' });
      logWarn('watch', `项目 ${projectId} 的 syncing 已超过租约 ${WATCH_LOCK_DURATION_MS}ms，按陈旧接管并重跑本轮`);
    }

    // ② 会话级咨询锁必须借 QueryRunner 独占一条连接：pg_advisory_lock 是会话级的，
    //    若锁与解锁分别落到连接池里两条不同连接，解锁会作用在别人的会话上（返回 false），
    //    本进程握着的那把锁将一直留到该连接断开 —— 现象是「这个项目此后无论 hook 还是轮询都不再同步」。
    const runner = this.ds.createQueryRunner();
    let locked = false;
    try {
      await runner.connect();
      const acquired: Array<{ ok: boolean }> = await runner.query(
        'SELECT pg_try_advisory_lock($1::int,$2::int) AS ok',
        [this.lockKey, projectId],
      );
      if (acquired[0]?.ok !== true) {
        await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'skip', skip: 'lock-busy' });
        return emptyRound();
      }
      locked = true;
      return await this.runLocked(projectId, project.lastSyncedRev);
    } finally {
      if (locked) {
        try {
          // 列名必须用 ` AS ok` 与取锁那侧一致：不加别名时真实 pg 驱动回的行是
          // `{ pg_advisory_unlock: true }`，读 `.ok` 恒为 undefined → 健康解锁也误报、真回归反而检不出
          const unlocked: Array<{ ok: boolean }> = await runner.query('SELECT pg_advisory_unlock($1::int,$2::int) AS ok', [
            this.lockKey,
            projectId,
          ]);
          // 返回 false = 本会话并未持有该锁：要么锁早已丢失，要么解锁落到了别的连接
          // （后者正是这套设计要防的回归，而它在这里会表现为「连接仍持锁、项目此后不再同步」）
          if (unlocked[0]?.ok !== true) {
            logWarn('watch', `项目 ${projectId} 咨询锁解锁返回 false：本连接可能仍在持锁，需排查看守进程`);
          }
        } catch (e) {
          // 解锁失败不得覆盖原始异常（连接断开时锁会随会话释放，只留痕）
          logWarn('watch', `项目 ${projectId} 咨询锁释放失败：${String(e)}`);
        }
      }
      await runner.release().catch(() => undefined);
    }
  }

  /**
   * 唤醒扫描一轮：读 kb:hook:wake:* → 逐个项目入队 watch-now；末了（若注入了对账器）做一次调度对账。
   * 返回本轮入队的项目数（= 本轮消耗掉的唤醒键数）。
   */
  async runWakeScan(): Promise<number> {
    const redis = this.requireRedis();
    const keys = await this.scanWakeKeys(redis);

    const ids: number[] = [];
    const invalid: string[] = [];
    for (const key of keys) {
      // 空串陷阱的另一面：`kb:hook:wake:` 切出来是 ''，Number('') === 0，必须显式按「非正整数」判废
      const id = Number(key.slice(HOOK_WAKE_KEY_PREFIX.length));
      if (Number.isInteger(id) && id > 0) ids.push(id);
      else invalid.push(key);
    }
    // 非法键在自家命名空间下就是脏数据：留着会每轮占掉预算，直接清理并留痕
    if (invalid.length > 0) {
      await redis.del(...invalid);
      logWarn('watch', `清理 ${invalid.length} 个格式非法的唤醒键：${invalid.slice(0, 5).join(',')}`);
    }

    // 单轮上限：按项目 id 升序取前 N —— 顺序稳定，未处理的键留到下一轮，不会出现「有的项目永远轮不到」
    const picked = limitProjects(
      ids.map((id) => ({ id })),
      this.cfg.watch.maxProjectsPerTick,
    ).map((p) => p.id);

    for (const projectId of picked) {
      await this.watchQueue.add(
        PROJECT_WATCH_JOB_NAME,
        { projectId },
        {
          // 刻意不设 jobId：bullmq 只接受「冒号分段数恰为 3」的自定义 jobId（兼容老 repeatable 口径），
          // `watch-now:<pid>`（2 段）会直接抛 `Custom Id cannot contain :`；
          // 而换成 3 段这种稳定 id 又会把「job 还在排队时的下一次唤醒」静默去重掉 ——
          // 唤醒键在扫描时已删除，队列是该轮之后唯一的信号，丢一次就是丢一次。
          // 重复的 watch-now job 本身很便宜：状态检查 + 咨询锁会把它挡成一次跳过。
          attempts: 1, // 唤醒只是「尽快跑一轮」：失败由下一次轮询兜底，不在队列里指数退避重试
          removeOnComplete: true, // 每 10s 一轮的唤醒 job 不能留在队列里堆积
          removeOnFail: true, // 失败事实已由 watch/error 审计 + projects.status + 站内信记录
        },
      );
      // 入队成功才删键：键是「本轮还没扫过这个项目」的唯一凭据，先删后入队会丢唤醒
      await redis.del(wakeKeyOf(projectId));
    }
    if (picked.length > 0) {
      logInfo('watch', `唤醒扫描：入队 ${picked.length} 个项目（发现 ${ids.length} 个唤醒键）`);
    }

    // ⑨ 调度自愈（N-1）：wake-scan 是本进程里唯一「每 KB_WATCH_WAKE_TICK_SEC 必跑一次」的 tick，
    //    调度对账搭它的车，`PATCH ... {watchIntervalSec}` 与「新建项目」都在下一个 tick 内生效。
    //    放在**唤醒键提升之后**：hook 唤醒是本 tick 的关键路径，先做完它，对账再怎么出问题都不影响本轮唤醒；
    //    对账失败**不吞**（原样上抛 → 本 job 失败 → worker.on('failed') 打印 + BullMQ 按调度重试），
    //    因为「调度静默不生效」正是本用例要防的事故模式，失败了却没人知道等于没修。
    //    未注入（单测/自定义装配）时整段跳过。
    await this.scheduler?.syncSchedules();

    return picked.length;
  }

  /** 已持锁的一轮：复用 change 2 的同步管道 → 读回游标 → 取区间 → 投递影响面 */
  private async runLocked(projectId: number, before: number | null): Promise<WatchRoundResult> {
    // ③④ svn update|checkout → 增量索引 → commits upsert → last_synced_rev 推进
    //    显式声明 advanceCursor=true：本路径是游标的唯一所有者，下面第⑤步读回的 after 才是「本批新增」的右端点。
    //    holdsProjectLock=true：本方法只在 runProjectWatch 拿到咨询锁之后执行，管道不得再自抢锁
    //    （同进程另一条连接 pg_try 同一把锁必失败，持锁者会被自己跳过）。
    await this.sync.process(
      {
        data: { projectId, mode: 'auto' },
        id: watchJobId(projectId),
      } as unknown as Job<SvnSyncJobData>,
      { advanceCursor: true, holdsProjectLock: true },
    );

    // ⑤ 游标只有管道这一个写者，必须回库重读，不能用内存里的旧值推断
    const fresh = await this.ds.getRepository(ProjectEntity).findOne({
      where: { id: projectId },
      select: { id: true, lastSyncedRev: true },
    });
    const after = fresh?.lastSyncedRev ?? 0;

    // ⑥ 首次启用（此前从未同步过）：这一轮只是把基线拉到 HEAD，仓库的全部历史都不是「新提交」。
    //    若按 (0,HEAD] 取区间，会把整段历史一次性灌给影响面/通知/评审。
    if (before === null) {
      if (after > 0) await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'baseline', head: after });
      return emptyRound();
    }

    // 空转：hook 重复投递、或 svn 侧没有新提交
    if (after <= before) return emptyRound();

    // ⑦ 本批区间 (before, after]：不假设连续（中间可能存在被过滤/无权限的修订）
    const rows: Array<{ revision: number }> = await this.ds.query(
      'SELECT revision FROM commits WHERE project_id=$1 AND revision>$2 AND revision<=$3 ORDER BY revision',
      [projectId, before, after],
    );
    const revisions = rows.map((r) => Number(r.revision)).filter((r) => Number.isFinite(r));
    if (revisions.length === 0) return emptyRound();

    // ⑧ batchId 取 `${projectId}-${after}`：项目内单调递增，同一个 after 被处理两次也只产出同一个批次
    //    （下游按 jobId 去重；用时间戳会为同一 after 造出两个批次）
    const batchId = `${projectId}-${after}`;
    const jobId = impactJobId(projectId, batchId);
    logInfo('watch', `发现新提交：项目 ${projectId} r${before + 1}:r${after} 共 ${revisions.length} 条（batchId=${batchId}）`);

    // ⑨ 入队前**先查同 jobId 的既有 job**：batchId 内容无关，同一个 after 重放（游标回拨是运维唯一的重放/
    //    恢复动作）会撞上同一个 jobId，而 bullmq 对仍在 completed/failed 集合里的 jobId 会让 `add` **静默
    //    no-op**（不抛错、返回旧 job）—— 批次永远不再执行，且原来的实现还会无条件写下 phase='batch' 的成功审计
    //    （谎报）。前一条在 failed 时重放同样不重跑 ⇒ 永久失败的批次无法靠重放救回，所以 failed 必须和
    //    completed 一样 remove 后重投；只有在途（waiting/active/delayed）才是真正的幂等去重。
    //    与 apps/api/src/queue/sync-queue.service.ts 的 enqueueSync 同一套模式（全仓本来就有正确先例）。
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'completed' || state === 'failed') {
        await existing.remove();
        logInfo('watch', `项目 ${projectId} 批次重放：旧影响面 job 已 ${state}，移除后重投（batchId=${batchId}）`);
        await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'impact-rerun', batchId, after, state });
      } else {
        logInfo('watch', `项目 ${projectId} 批次在途去重：影响面 job 当前 ${state}，跳过重复投递（batchId=${batchId}）`);
        await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'impact-duplicate', batchId, after, state });
        return { revisions, batchId };
      }
    }

    await this.queue.add(
      IMPACT_JOB_NAME,
      { projectId, revisions, batchId },
      {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: 86400, count: 200 },
        removeOnFail: { age: 86400 },
      },
    );
    await writeAudit(this.ds, projectId, 'watch', 'ok', {
      phase: 'batch',
      batchId,
      after,
      revisions: revisions.length,
    });
    return { revisions, batchId };
  }

  /** 用 SCAN 而非 KEYS：同一实例上住着 BullMQ 的键空间，KEYS 会阻塞整个 Redis */
  private async scanWakeKeys(redis: WakeRedis): Promise<string[]> {
    const found = new Set<string>();
    let cursor = '0';
    do {
      const [next, page] = await redis.scan(cursor, 'MATCH', `${HOOK_WAKE_KEY_PREFIX}*`, 'COUNT', WAKE_SCAN_PAGE);
      for (const key of page) found.add(key);
      cursor = next;
    } while (cursor !== '0');
    return [...found];
  }

  private requireRedis(): WakeRedis {
    if (!this.redis) throw new Error('唤醒扫描缺少 Redis 客户端：请通过 WatchDeps.redis 注入');
    return this.redis;
  }
}

/** watch 队列的分派：wake-scan 是全局扫描（无项目维度），其余按 job.data.projectId 跑单项目一轮 */
export async function dispatchWatchJob(
  processor: Pick<WatchProcessor, 'runProjectWatch' | 'runWakeScan'>,
  job: { name?: string; data?: unknown },
): Promise<unknown> {
  if (job.name === WAKE_SCAN_JOB_NAME) return processor.runWakeScan();
  const { projectId } = (job.data ?? {}) as { projectId?: unknown };
  if (typeof projectId !== 'number') {
    throw new Error(`watch job 载荷缺少 projectId：${JSON.stringify(job.data)}`);
  }
  return processor.runProjectWatch(projectId);
}
