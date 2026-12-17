import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, Worker, type Job } from 'bullmq';
import Redis from 'ioredis';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE, ProjectEntity } from '@kb/db';
import {
  QUEUE_IMPACT,
  QUEUE_WATCH,
  QUEUE_WATCH_SCAN,
  assertMasterKeyUsable,
  createCredentialCipher,
  loadPlatformConfig,
  logError,
  logInfo,
  logWarn,
  writeInboxToAdmins,
  type ImpactJobData,
} from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { createCodegraphClient } from '@kb/codegraph-client';
import { SvnSyncProcessor } from '../sync/svn-sync.processor';
import { writeAudit } from '../sync/audit';
import { WatchSchedulerService } from './watch-scheduler.service';
import { WATCH_LOCK_DURATION_MS, WatchProcessor, dispatchWatchJob, type WatchQueue } from './watch.processor';

/**
 * 提交监听的 worker：装配 watch 链路的全部外部依赖，并持有 worker 与调度器。
 *
 * 为什么调度器在这里 new 而不是注册进 app.module：
 * WatchSchedulerService 的构造参数（queue / PlatformConfig）不是可注入 token，
 * WatchProcessor 的 WatchDeps 同理——注册成 Nest provider 会在启动期 DI 解析失败。
 * 两者都由本服务（真正需要它们的人）装配并持有，app.module 只登记可自行构造的服务。
 *
 * 失败语义：处理器抛错 → BullMQ 重试；重试耗尽后统一在本服务的 failed 处理里收口
 * （项目置 error + watch/error 审计 + 给所有 admin 投一条 level=alert 站内信）。
 */
@Injectable()
export class WatchWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;
  private scanWorker?: Worker;
  private redis?: Redis;
  private watchQueue?: Queue;
  private scanQueue?: Queue;
  private impactQueue?: Queue;
  private scheduler?: WatchSchedulerService;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    await assertMasterKeyUsable(this.ds, cfg.masterKey); // 拒启语义与 api/SyncWorkerService 一致
    await this.reconcileStaleSyncing();
    const cipher = cfg.masterKey ? createCredentialCipher(cfg.masterKey) : null;
    const svn = new SvnClient();
    const sync = new SvnSyncProcessor(this.ds, cipher, svn, createCodegraphClient({
      buildTimeoutMs: cfg.indexBuild.timeoutMs,
      syncTimeoutMs: cfg.indexSync.timeoutMs,
    }), cfg.productsRoot);

    // 唤醒键连接独立于 BullMQ 的连接（后者被 blocking 命令长期占用）
    this.redis = new Redis(cfg.redis.port, cfg.redis.host, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    // 无监听者的 'error' 事件会直接抛出并终止进程：Redis 抖动不该打挂 worker
    this.redis.on('error', (e: Error) => logWarn('watch', `Redis 连接异常：${e.message}`));

    this.watchQueue = new Queue(QUEUE_WATCH, { connection: cfg.redis });
    // 唤醒扫描的独立队列（缺陷 D）：项目轮单槽被大仓库索引长期占住时，扫描 tick 仍必须准点跑。
    this.scanQueue = new Queue(QUEUE_WATCH_SCAN, { connection: cfg.redis });
    this.impactQueue = new Queue(QUEUE_IMPACT, { connection: cfg.redis });

    // 调度器复用本服务持有的两条队列：队列生命周期归本服务（onModuleDestroy 统一关闭）。
    // **必须在 processor 之前建**：processor 的每轮 wake-scan tick 末尾要调它做调度对账（N-1），
    // 否则 PATCH 改间隔与新建项目都要等 worker 重启才生效，而且没有任何报错。
    this.scheduler = new WatchSchedulerService(this.ds, this.watchQueue as WatchQueue, cfg, this.scanQueue as WatchQueue);

    const processor = new WatchProcessor({
      ds: this.ds,
      svn,
      sync,
      queue: this.impactQueue as Queue<ImpactJobData>,
      watchQueue: this.watchQueue as WatchQueue,
      redis: this.redis,
      cfg,
      scheduler: this.scheduler,
    });

    this.worker = new Worker(QUEUE_WATCH, (job) => dispatchWatchJob(processor, job), {
      connection: cfg.redis,
      concurrency: 1, // 单项目 watch 串行：一个项目的 svn update 不该和另一个项目抢带宽/索引
      lockDuration: WATCH_LOCK_DURATION_MS, // 与守卫的过期接管同源：超过它就认定持有者已死（见常量注释）
    });
    this.worker.on('failed', (job, err) => void this.handleJobFailed(job, err));
    this.worker.on('error', (err) => logError('watch', `worker 异常：${err.message}`));

    // 扫描 worker 独立于项目轮：wake-scan 只做 SCAN/入队/对账（毫秒级），但必须每 tick 都跑得到。
    // 两者共用一个 processor —— 处理器本身无跨轮状态，dispatch 按 job 名分流。
    this.scanWorker = new Worker(QUEUE_WATCH_SCAN, (job) => dispatchWatchJob(processor, job), {
      connection: cfg.redis,
      concurrency: 1,
      lockDuration: WATCH_LOCK_DURATION_MS,
    });
    this.scanWorker.on('failed', (job, err) => void this.handleJobFailed(job, err));
    this.scanWorker.on('error', (err) => logError('watch-scan', `worker 异常：${err.message}`));

    // 启动对账：进程重起后按 DB 全量重建调度（此后每轮 wake-scan tick 还会再对账一次，见 processor）
    await this.scheduler.syncSchedules();
    logInfo('watch', `已连接 ${QUEUE_WATCH}（concurrency=1）与 ${QUEUE_WATCH_SCAN}（扫描独立队列），并完成调度对账`);
  }

  /**
   * 启动对账（D1①）：回收上一个进程死在同步中途遗留的 `status='syncing'`。
   *
   * `SvnSyncProcessor` 第一行就把 status 置 syncing，只有跑到终态回写才会改回 ready/error；进程在两者
   * 之间被杀（`nest start --watch` 热重启、容器重调度、OOM）时这个状态就永远留着，而 watch 轮次的
   * `status==='syncing'` 守卫会把此后每一轮都跳成 `info` 审计 —— 不触发任何终态告警，该项目的 watch
   * 路径从此永久死亡（BullMQ 的 stalled 重试也会撞上同一守卫）。
   *
   * **时间界取「租约」而不是「本进程启动时刻」**：任何合法的 syncing 都活不过一个租约——同步管道自己的
   * `lockDuration`（见 `WATCH_LOCK_DURATION_MS`）与 svn 客户端超时都 ≤ 它，而每次重试都会重新刷新
   * `updated_at`。所以「早于 now-租约」是**可证明**的死亡判据。
   * 「早于本进程启动时刻」则不是：邻居实例的 `updated_at` 写在**它自己那一轮同步的开头**，只要它开始得比
   * 本进程早（常态：先起 A、后重启 B），它同样满足「早于本进程启动时刻」—— 本进程照旧会清掉一个**正在跑**
   * 的同步，窄窗口一点没关上；而 `updated_at < min(本进程启动时刻, now-租约)` 里的 min 恒等于后者
   * （本进程启动时刻 ≈ now > now-租约），所以那个条件是被本条件**蕴含**的，加上去只是死重量。
   *
   * 与守卫里的租约过期接管（`WatchProcessor` 的 D1②）互补：这里在启动时**立即**回收已经过期的遗留，
   * 那里负责「worker 没重启但同步线程卡死」以及启动时还没过期的遗留（等到过期那一刻接管）。
   *
   * 裸 `query()` 的 UPDATE 回的是 `[rows, rowCount]` 二元组：行数只能从第二个元素读（读 `.length` 会恒假）。
   * 返回回收行数，便于观测与用例断言。
   */
  async reconcileStaleSyncing(): Promise<number> {
    const staleBefore = new Date(Date.now() - WATCH_LOCK_DURATION_MS);
    const [, affected] = (await this.ds.query(
      `UPDATE projects SET status='ready' WHERE status='syncing' AND updated_at < $1`,
      [staleBefore],
    )) as [unknown, number];
    const healed = Number(affected) || 0;
    if (healed > 0) logWarn('watch', `启动对账：回收 ${healed} 个卡在 syncing 的项目（上一个进程死在同步中途）`);
    return healed;
  }

  /**
   * 失败处理体（worker.on('failed') 的实体）：
   * - 重试未耗尽：只告警，不动项目状态（避免把「还会重试」误报成终态）；
   * - 重试耗尽：项目置 error + watch/error 审计 + 给所有 admin 投 level=alert 的站内信；
   * - 同一事故内重复（上一条 watch/error 审计与本次同因、且中间没有成功轮）：只回写 + 审计，不再刷站内信。
   *
   * 站内信只落库、不读静默时段、不走渠道（alert 级本就豁免静默）；写入面走 `@kb/shared` 的
   * `writeInboxToAdmins`——全仓站内信 INSERT 只此一份，改列宽/加字段不会漏改这里的拷贝。
   */
  async handleJobFailed(job: Job<unknown> | undefined, err: Error): Promise<void> {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < attempts) {
      logWarn('watch', `任务 ${job.id} 第 ${job.attemptsMade}/${attempts} 次失败，将重试：${err.message}`);
      return;
    }

    const { projectId } = (job.data ?? {}) as { projectId?: unknown };
    if (typeof projectId !== 'number') {
      // wake-scan 没有项目维度：只留日志（它的失败会表现为整体监听停滞）
      logError('watch', `任务 ${job.id} 终态失败（无项目维度）：${err.message}`);
      return;
    }

    const message = err.message.slice(0, 300);
    const errorMsg = err.message.slice(0, 500);
    try {
      const repo = this.ds.getRepository(ProjectEntity);
      const project = await repo.findOne({ where: { id: projectId }, select: { id: true, name: true } });
      // 项目已删：sync_events/notifications 都有外键，写入只会持续报错，且没有收件对象
      if (!project) {
        logError('watch', `项目 ${projectId} 不存在，跳过终态回写：${message}`);
        return;
      }
      // 告警幂等闸：同因持续失败会每 tick 给每个 admin 刷一条告警（T3 的 template 现在有 attempts=3，
      // 但重试耗尽后每一轮仍会重新终态化一次）。去重键取「**本轮事故内**上一条 watch/error 审计的 message」，
      // 必须在写新审计**之前**读：
      // - 不能用 projects.status/errorMsg —— SvnSyncProcessor 第一行就把 status 置 syncing、errorMsg 置 null，
      //   终态化时读到的 status 恒为 'syncing'，那样的闸门在生产路径上永不命中；
      // - 必须带**事故边界**（id > 最近一次成功轮的收尾审计）：成功轮只写 `svn/info{phase:'done'}`／`watch/ok`，
      //   那条 error 行会一直留着；不划边界的话「失败 → 恢复 → 又一个独立故障、文案恰好相同」会被永久静默
      //   （SvnError 文案内嵌 URL，同一项目跨故障逐字相同完全可能）—— 而「失败没人看见」正是本功能要防的；
      // - 成功轮的收尾审计就取管道的 `svn/info{phase:'done'}`：空闲轮不写任何 watch 审计，
      //   只有它是「这一轮真的跑完了」的既成事实（跨进程重启、多 worker 实例同样有效）。
      // - 还必须只认**本链路自己的终态行**（phase='final'，兼容无 phase 的历史行）：impact 任务的终态审计
      //   同样落 kind='watch' + status='error'（detail.phase='impact-final'，字段名也含 message），
      //   不过滤的话它会占住本闸门读的「最近一条」，把同文案的重复失败误判成新事故 → 给全体 admin 重复告警。
      const lastFinal: Array<{ message: string | null }> = await this.ds.query(
        `SELECT detail->>'message' AS message FROM sync_events
          WHERE project_id=$1 AND kind='watch' AND status='error'
            AND (detail->>'phase' IS NULL OR detail->>'phase' = 'final')
            AND id > COALESCE((SELECT max(id) FROM sync_events
                                WHERE project_id=$1 AND kind='svn' AND status='info'
                                  AND detail->>'phase'='done'), 0)
          ORDER BY id DESC LIMIT 1`,
        [projectId],
      );
      const alreadyAlerted = lastFinal[0]?.message === message;
      await repo.update(projectId, { status: 'error', errorMsg });
      await writeAudit(this.ds, projectId, 'watch', 'error', { phase: 'final', message });
      if (alreadyAlerted) {
        logWarn('watch', `项目 ${projectId} 同因失败重复终态化，跳过站内信：${message}`);
        return;
      }
      await writeInboxToAdmins(
        this.ds,
        projectId,
        `提交监听失败：${project.name}`,
        `项目「${project.name}」的代码同步在重试耗尽后仍然失败，提交监听本轮未完成：${message}`,
        `/projects/${projectId}`,
        'alert',
      );
      logError('watch', `项目 ${projectId} 提交监听最终失败：${message}`);
    } catch (e) {
      // 失败路径自身再失败不能把 worker 打挂（与 SyncWorkerService 同款兜底）
      logError('watch', `终态回写失败：${String(e)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.scanWorker?.close();
    // 调度器与处理器共用本服务持有的队列，故不调用 scheduler.onModuleDestroy（避免双关闭）
    await this.watchQueue?.close();
    await this.scanQueue?.close();
    await this.impactQueue?.close();
    await this.redis?.quit().catch(() => undefined);
  }
}
