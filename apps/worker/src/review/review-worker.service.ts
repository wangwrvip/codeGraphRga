import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, Worker, type Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '@kb/db';
import {
  QUEUE_REVIEW,
  QUEUE_REVIEW_TIMEOUT,
  assertMasterKeyUsable,
  loadPlatformConfig,
  type ReviewJobData,
  type ReviewTimeoutJobData,
} from '@kb/shared';
import { NotifyProcessor } from '../notify/notify.processor';
import { NotifyWorkerService } from '../notify/notify-worker.service';
import { ReviewProcessor, type ReviewRunResult } from './review.processor';
import { TimeoutProcessor } from './timeout.processor';

/**
 * 评审链路 worker：装配 `ReviewProcessor`（自动建评审）与 `TimeoutProcessor`（超时提醒），
 * 并持有两条队列的消费者。
 *
 * 装配位置与 WatchWorkerService/ImpactWorkerService/NotifyWorkerService 同理：两个处理器的
 * 构造参数（`ReviewDeps` / `TimeoutDeps`）不是可注入 token，注册成 Nest provider 会在启动期
 * DI 解析失败——由真正需要它们的本服务装配并持有，app.module 只登记能自行构造的服务。
 *
 * `notify` 用**自建**的 NotifyProcessor 而不是 NotifyWorkerService 内部那一个（它是私有的），
 * 但 `channelsOf` 直接复用 `NotifyWorkerService.channelsFor`——渠道装配（主密钥解密 +
 * createChannels）全仓只此一份，不在评审链路上写第二份（T10 交接的同一纪律）。
 *
 * 失败语义：处理器内部已把「没配路由 / 没人可指派 / 评审已被删」降级为正常路径，故这里只在
 * 数据库级异常时看到抛错；重试耗尽只留日志——**不改 projects.status**（评审链路的失败不代表
 * 代码同步出了问题，与 ImpactWorkerService/NotifyWorkerService 同口径）。
 */
@Injectable()
export class ReviewWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;
  private timeoutWorker?: Worker;
  private timeoutQueue?: Queue<ReviewTimeoutJobData>;

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly notifyWorker: NotifyWorkerService,
  ) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    // 与 api/SyncWorkerService/Watch/Impact/Notify 一致的拒启语义：主密钥缺失而有密文时，
    // 评审的指派通知会整片降级成站内信，宁可在启动期就报错
    await assertMasterKeyUsable(this.ds, cfg.masterKey);

    // 超时队列由本服务持有（既是入队面也是消费面的队列）；评审队列只消费不入队
    this.timeoutQueue = new Queue(QUEUE_REVIEW_TIMEOUT, { connection: cfg.redis });
    const notify = new NotifyProcessor({
      ds: this.ds,
      channelsOf: (projectId) => this.notifyWorker.channelsFor(projectId),
    });

    const processor = new ReviewProcessor({
      ds: this.ds,
      notify,
      timeoutQueue: this.timeoutQueue,
      // T19 注入真实队列（QUEUE_AI_REVIEW）：本任务只保证「有队列且开关为真时确实入队」，
      // 留 null 是为了不在 T19 之前投出一批无人消费的 AI 任务（评审照建，只是不排 AI）
      aiQueue: null,
    });
    const timeout = new TimeoutProcessor({ ds: this.ds, notify });

    this.worker = new Worker(QUEUE_REVIEW, (job) => dispatchReviewJob(processor, job), {
      connection: cfg.redis,
      concurrency: 1, // 一个批次内逐 revision 建评审 + 投递通知：并发只会让同一批互相抢唯一约束
    });
    this.worker.on('failed', (job, err) => logFailed('review', job, err));
    this.worker.on('error', (err) => console.error(`[review] worker 异常：${err.message}`));

    this.timeoutWorker = new Worker(QUEUE_REVIEW_TIMEOUT, (job) => dispatchTimeoutJob(timeout, job), {
      connection: cfg.redis,
      concurrency: 1, // 提醒要写站内信 + 可能推渠道：与 notify 同款，不并发放大
    });
    this.timeoutWorker.on('failed', (job, err) => logFailed('review-timeout', job, err));
    this.timeoutWorker.on('error', (err) => console.error(`[review-timeout] worker 异常：${err.message}`));

    console.log(`[review] 已连接 ${QUEUE_REVIEW}（建评审）与 ${QUEUE_REVIEW_TIMEOUT}（超时提醒）`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.timeoutWorker?.close();
    await this.timeoutQueue?.close();
  }
}

/**
 * 两条队列的 job 入口。载荷非法**直接抛错**：交给 BullMQ 重试与终态化，而不是当作
 * 「空批次 / 没有可提醒的」静默跑完——静默会让「评审没建、提醒没发」变成无信号故障
 * （与 ImpactWorkerService.dispatch / dispatchNotifyJob 同口径，且保持 rejected promise 契约）。
 */
export async function dispatchReviewJob(
  processor: ReviewProcessor,
  job: { data?: unknown },
): Promise<ReviewRunResult> {
  const { projectId, revisions, batchId } = (job?.data ?? {}) as Partial<ReviewJobData>;
  if (typeof projectId !== 'number' || !Array.isArray(revisions) || typeof batchId !== 'string') {
    throw new Error(`review job 载荷非法：${JSON.stringify(job?.data)}`);
  }
  return processor.runBatch(projectId, revisions, batchId);
}

export async function dispatchTimeoutJob(processor: TimeoutProcessor, job: { data?: unknown }): Promise<void> {
  const { reviewId, escalate } = (job?.data ?? {}) as Partial<ReviewTimeoutJobData>;
  if (typeof reviewId !== 'number' || typeof escalate !== 'boolean') {
    throw new Error(`review-timeout job 载荷非法：${JSON.stringify(job?.data)}`);
  }
  return processor.run(reviewId, escalate);
}

/**
 * 终态失败只留日志 + 审计：评审是**每个 revision 一条**的细粒度产物，单个 revision 建不出来
 * 不该把一个数据同步正常的项目标成事故；下一次同批重投或下一个批次会自然覆盖它。
 */
function logFailed(kind: string, job: Job<unknown> | undefined, err: Error): void {
  if (!job) return;
  const attempts = job.opts.attempts ?? 1;
  const message = err.message.slice(0, 300);
  if (job.attemptsMade < attempts) {
    console.warn(`[${kind}] 任务 ${job.id} 第 ${job.attemptsMade}/${attempts} 次失败，将重试：${message}`);
    return;
  }
  console.error(`[${kind}] 任务 ${job.id} 终态失败：${message}`);
}
