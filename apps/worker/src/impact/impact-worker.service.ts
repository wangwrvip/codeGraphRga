import { join } from 'node:path';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, Worker, type Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '@kb/db';
import {
  QUEUE_IMPACT,
  QUEUE_NOTIFY,
  QUEUE_REVIEW,
  SVN_TIMEOUT_MS,
  assertMasterKeyUsable,
  createCredentialCipher,
  loadPlatformConfig,
  logError,
  logInfo,
  logWarn,
  type ImpactJobData,
  type NotifyJobData,
  type ReviewJobData,
} from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { ImpactProcessor, NOTIFY_JOB_NAME, REVIEW_JOB_NAME } from './impact.processor';
import { SqliteNodeLookup } from './node-lookup';
import { writeAudit } from '../sync/audit';

/** 影响半径深度：design §2.1 的实测口径（d=2 已是传递闭包，再深噪声远大于收益） */
const IMPACT_DEPTH = 2;
/**
 * 影响面一批要 spawn 的 codegraph 进程数 = 符号数（每个符号一次 `impact`，单次上限 60s），
 * 远大于 watch 的一轮 svn 操作，故锁窗口取单次 svn 超时的两倍：锁太短会让长批次被判 stalled 而重复跑。
 */
const IMPACT_LOCK_MS = SVN_TIMEOUT_MS * 2;

/**
 * 影响面 worker：装配 ImpactProcessor 的全部外部依赖并持有 worker 与下游两条队列。
 *
 * 装配位置与 WatchWorkerService 同理：ImpactProcessor 的构造参数（ImpactDeps2）不是可注入 token，
 * 注册成 Nest provider 会在启动期 DI 解析失败——由真正需要它的本服务装配并持有，
 * app.module 只登记能自行构造的服务。
 *
 * 失败语义：处理器内部已把「算不出来」降级为 unavailable 落库（不抛错），所以本服务只在
 * 数据库级异常（连 UPDATE 都失败）时看到抛错；重试耗尽后审计告警，但**不改 projects.status**——
 * 影响面是通知/评审页的质量项，不该把一个数据同步正常的项目标成 error。
 */
@Injectable()
export class ImpactWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;
  private impactQueue?: Queue<ImpactJobData>;
  private notifyQueue?: Queue<NotifyJobData>;
  private reviewQueue?: Queue<ReviewJobData>;
  private processor?: ImpactProcessor;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    // 本服务不解密凭据（凭据解密在 ImpactProcessor.resolveAuth 里按项目做），但保留与
    // api/SyncWorkerService/WatchWorkerService 一致的拒启语义：主密钥缺失而有密文时，
    // 带凭据项目的影响面会整片降级成 unavailable，宁可在启动期就报错
    await assertMasterKeyUsable(this.ds, cfg.masterKey);
    const cipher = cfg.masterKey ? createCredentialCipher(cfg.masterKey) : null;

    const query = new CodegraphQueryClient();
    this.impactQueue = new Queue(QUEUE_IMPACT, { connection: cfg.redis });
    this.notifyQueue = new Queue(QUEUE_NOTIFY, { connection: cfg.redis });
    this.reviewQueue = new Queue(QUEUE_REVIEW, { connection: cfg.redis });

    this.processor = new ImpactProcessor({
      ds: this.ds,
      svn: new SvnClient(),
      cipher,
      lookupFactory: (workdir) => new SqliteNodeLookup(join(workdir, '.codegraph', 'codegraph.db')),
      callersFactory: (workdir) => (symbol) => query.impact(workdir, symbol, { depth: IMPACT_DEPTH }),
      queue: downstreamRouter(this.notifyQueue, this.reviewQueue),
    });

    this.worker = new Worker(QUEUE_IMPACT, (job) => dispatchImpactBatch(this.processor!, job), {
      connection: cfg.redis,
      concurrency: 1, // 一个批次会串行 spawn 大量 codegraph 进程：并发只会互相抢索引库与 CPU
      lockDuration: IMPACT_LOCK_MS,
    });
    this.worker.on('failed', (job, err) => void this.handleJobFailed(job, err));
    this.worker.on('error', (err) => logError('impact', `worker 异常：${err.message}`));
    logInfo('impact', `已连接 ${QUEUE_IMPACT}（concurrency=1），下游投递 ${QUEUE_NOTIFY} / ${QUEUE_REVIEW}`);
  }

  /**
   * 终态失败处理：重试未耗尽只告警；耗尽后写审计（kind 用 'watch'——影响面是本 change 的 watch 管道
   * 下游的一环；**刻意不用 'impact'**：watch-worker 的告警幂等闸按 `kind='watch' AND phase IN (NULL,'final')`
   * 划事故边界，这条终态行必须留在那个 kind 里，否则同文案的重复失败会被误判成新事故、给全体 admin 重复告警
   * （见 impact.int.spec 的「跨任务：impact 的终态审计不得顶掉 watch 的告警幂等闸」）。
   */
  async handleJobFailed(job: Job<unknown> | undefined, err: Error): Promise<void> {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    const message = err.message.slice(0, 300);
    if (job.attemptsMade < attempts) {
      logWarn('impact', `任务 ${job.id} 第 ${job.attemptsMade}/${attempts} 次失败，将重试：${message}`);
      return;
    }
    const { projectId, batchId } = (job.data ?? {}) as { projectId?: unknown; batchId?: unknown };
    logError('impact', `任务 ${job.id} 终态失败（项目 ${String(projectId)} 批次 ${String(batchId)}）：${message}`);
    if (typeof projectId !== 'number') return;
    try {
      await writeAudit(this.ds, projectId, 'watch', 'error', {
        phase: 'impact-final',
        batchId: typeof batchId === 'string' ? batchId : null,
        message,
      });
    } catch (e) {
      // 失败路径自身再失败不能把 worker 打挂（与 WatchWorkerService/SyncWorkerService 同款兜底）
      logError('impact', `终态审计写入失败：${String(e)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.impactQueue?.close();
    await this.notifyQueue?.close();
    await this.reviewQueue?.close();
  }
}

/**
 * 影响面 job 的入口（导出以便单测直接钉住载荷校验与**重试语义**，无需起 Worker/Redis；
 * 与 dispatchNotifyJob/dispatchReviewJob/dispatchWatchJob 同一口径）。
 *
 * 载荷校验：坏载荷直接抛错（由 BullMQ 重试/终态化），不静默算空。
 *
 * `job.attemptsMade` **必须原样传下去**：下游投递要用它区分「运维重放（首投，0）」与
 * 「BullMQ 自动重试（同一个 job 再执行，>0）」—— 自动重试时下游若已 completed，说明用户已经收到过，
 * 再投一次就是用户可见的重复通知（详见 ImpactProcessor.enqueueDownstream）。
 */
export async function dispatchImpactBatch(
  processor: Pick<ImpactProcessor, 'runBatch'>,
  job: { data?: unknown; attemptsMade?: number },
): Promise<number> {
  const { projectId, revisions, batchId } = (job?.data ?? {}) as Partial<ImpactJobData>;
  if (typeof projectId !== 'number' || !Array.isArray(revisions) || typeof batchId !== 'string') {
    throw new Error(`impact job 载荷非法：${JSON.stringify(job?.data)}`);
  }
  return processor.runBatch(projectId, revisions, batchId, { attempt: job.attemptsMade ?? 0 });
}

/**
 * ImpactDeps2.queue 声明为**单条** Queue，但 notify 与 review 分属两条队列（QUEUE_NOTIFY / QUEUE_REVIEW，
 * 各自有独立消费者；两者通过 jobId 前缀共用「按批去重」的语义）。这里给一个按 job 名 / jobId 前缀分流
 * 的适配器——分成两个字段会改掉 T5 简报定下的接口契约。
 *
 * 未知 job 名直接抛错：静默落到 notify 会把「job 名错配」变成无信号故障（评审不建、通知重复），
 * 抛错至少让处理器那侧的 try/catch + 审计把这件事记下来。
 *
 * `getJob` 是 D2 补下游时新增的一面：处理器入队前要先查同 jobId 的既有 job（completed/failed 必须
 * remove 后重投，在途才是真幂等）。`add` 按 job 名分流，而 `getJob` 只拿得到 jobId，故按
 * `notify:` / `review:` 前缀分流（notifyJobId/reviewJobId 的 3 段式格式由 @kb/shared 定死）。
 * 前缀未知同样抛错：返回 undefined 会把「查重放」静默退化成「永远当新 job 投」。
 */
export function downstreamRouter(
  notify: Queue<NotifyJobData>,
  review: Queue<ReviewJobData>,
): Queue<NotifyJobData | ReviewJobData> {
  const byName: Record<string, Queue<NotifyJobData> | Queue<ReviewJobData>> = {
    [NOTIFY_JOB_NAME]: notify,
    [REVIEW_JOB_NAME]: review,
  };
  const byJobIdPrefix = (jobId: string): Queue<NotifyJobData> | Queue<ReviewJobData> | undefined =>
    jobId.startsWith(`${NOTIFY_JOB_NAME}:`)
      ? notify
      : jobId.startsWith(`${REVIEW_JOB_NAME}:`)
        ? review
        : undefined;
  const router = {
    // 保持真 Queue.add 的 promise 契约：未知 job 名以 rejected promise 形式失败，而不是同步抛
    async add(name: string, data: unknown, opts?: unknown) {
      const target = byName[name];
      if (!target) throw new Error(`未知 job 名「${name}」：下游只有 ${NOTIFY_JOB_NAME}/${REVIEW_JOB_NAME} 两条队列`);
      return target.add(name, data as never, opts as never);
    },
    async getJob(jobId: string) {
      const target = byJobIdPrefix(jobId);
      if (!target) throw new Error(`未知 jobId「${jobId}」：下游只有 ${NOTIFY_JOB_NAME}/${REVIEW_JOB_NAME} 两条队列`);
      return target.getJob(jobId);
    },
  };
  return router as unknown as Queue<NotifyJobData | ReviewJobData>;
}
