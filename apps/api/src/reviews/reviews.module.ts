import { Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import { QUEUE_NOTIFY, QUEUE_REVIEW_TIMEOUT, loadPlatformConfig, type NotifyJobData, type ReviewTimeoutJobData } from '@kb/shared';
import { DbModule } from '../bootstrap/db.module';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';
import { createTimeoutRemover } from './review-timeout';
import { REVIEW_RESULT_NOTIFIER, createReviewResultNotifier } from './review-result';
import { REVIEW_TIMEOUT_REMOVER } from './types';

/**
 * 本模块自持的两条队列（`QUEUE_REVIEW_TIMEOUT` 取消 / `QUEUE_NOTIFY` 结果回流）。
 *
 * 为什么自持而不是复用 SyncModule 的 SyncQueueService：那一条是 `QUEUE_SVN_SYNC`，
 * 与评审无关。同名 Queue 多实例在 BullMQ 里是安全的（连接各自独立、Redis 侧共享同一份
 * 键），`HistoryModule` 对 `SyncQueueService` 就是这么做的。生命周期归本模块（onModuleDestroy 关闭）。
 */
@Injectable()
export class ReviewQueues implements OnModuleDestroy {
  readonly timeout: Queue<ReviewTimeoutJobData>;
  readonly notify: Queue<NotifyJobData>;

  constructor() {
    const cfg = loadPlatformConfig(process.cwd());
    const connection = { host: cfg.redis.host, port: cfg.redis.port };
    this.timeout = new Queue(QUEUE_REVIEW_TIMEOUT, { connection });
    this.notify = new Queue(QUEUE_NOTIFY, { connection });
  }

  async onModuleDestroy(): Promise<void> {
    await this.timeout.close();
    await this.notify.close();
  }
}

/**
 * 评审域：状态流转 + 终态副作用（T13 起补上真实队列实现）。
 *
 * `REVIEW_TIMEOUT_REMOVER` / `REVIEW_RESULT_NOTIFIER` 在这里**从 no-op 替换成真实实现**：
 * 前者按 3 段 jobId 把 remind 与 escalate 两个延迟任务都移除，后者把结果回流投进
 * `QUEUE_NOTIFY`（api 侧不做渠道推送，见 review-result.ts 的文件头）。
 * 两个 provider 都导出，便于集成用例直接断言「装配的是真实现」而不是只看行为。
 */
@Module({
  imports: [DbModule],
  controllers: [ReviewsController],
  providers: [
    ReviewsService,
    ReviewQueues,
    {
      provide: REVIEW_TIMEOUT_REMOVER,
      useFactory: (q: ReviewQueues) => createTimeoutRemover(q.timeout),
      inject: [ReviewQueues],
    },
    {
      provide: REVIEW_RESULT_NOTIFIER,
      useFactory: (q: ReviewQueues, ds: DataSource) => createReviewResultNotifier(ds, q.notify),
      inject: [ReviewQueues, DATA_SOURCE],
    },
  ],
  exports: [ReviewsService, REVIEW_TIMEOUT_REMOVER, REVIEW_RESULT_NOTIFIER],
})
export class ReviewsModule {}
