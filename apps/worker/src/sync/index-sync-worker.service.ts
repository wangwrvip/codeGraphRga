import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '@kb/db';
import {
  INDEX_SYNC_CRON,
  INDEX_SYNC_JOB_NAME,
  INDEX_SYNC_SCHEDULER_ID,
  INDEX_SYNC_TIMEZONE,
  QUEUE_INDEX_SYNC,
  loadPlatformConfig,
  logError,
  logInfo,
} from '@kb/shared';
import { createCodegraphClient } from '@kb/codegraph-client';
import { IndexSyncProcessor, type IndexSyncSummary } from './index-sync.processor';

/** 每日索引任务载荷（仅标记来源，当前处理器按 DB 扫描全部 dirty 项目） */
export interface IndexSyncJobData {
  trigger: 'daily';
}

/**
 * 每日索引同步的 job 入口（抽出具名函数便于单测覆盖接线，不直接起真实 BullMQ Worker）。
 */
export function runDailyIndexSyncJob(
  processor: Pick<IndexSyncProcessor, 'runDaily'>,
): Promise<IndexSyncSummary> {
  return processor.runDaily();
}

/**
 * 每日凌晨 2 点 codegraph 增量索引 worker。
 *
 * 独立队列 `index-sync`（concurrency=1）与每日 02:00（Asia/Shanghai）BullMQ Job Scheduler：
 * - 与 SVN watch 彻底解耦：SVN 更新不再触发 codegraph，watch 只置 `index_dirty`；
 * - 到点扫描启用且 dirty 的项目，逐项目取项目咨询锁、复核无在途 codegraph 后同步；
 * - 旧的 codegraph 仍在跑时跳过（不杀进程、不抢锁），同步超时由客户端（默认 4h）控制。
 */
@Injectable()
export class IndexSyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private queue?: Queue<IndexSyncJobData>;
  private worker?: Worker<IndexSyncJobData>;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    this.queue = new Queue<IndexSyncJobData>(QUEUE_INDEX_SYNC, { connection: cfg.redis });
    const processor = new IndexSyncProcessor({
      ds: this.ds,
      codegraph: createCodegraphClient({
        buildTimeoutMs: cfg.indexBuild.timeoutMs,
        syncTimeoutMs: cfg.indexSync.timeoutMs,
      }),
      productsRoot: cfg.productsRoot,
    });

    this.worker = new Worker<IndexSyncJobData>(
      QUEUE_INDEX_SYNC,
      () => runDailyIndexSyncJob(processor),
      { connection: cfg.redis, concurrency: 1 },
    );
    this.worker.on('error', (err) => logError('index-sync', `worker 异常：${err.message}`));
    this.worker.on('failed', (job, err) => {
      logError('index-sync', `每日索引任务 ${job?.id ?? '(unknown)'} 失败：${err.message}`);
    });

    // 固定每日 02:00（Asia/Shanghai）：容器时区通常为 UTC，必须显式传 tz，否则会晚 8 小时
    await this.queue.upsertJobScheduler(
      INDEX_SYNC_SCHEDULER_ID,
      { pattern: INDEX_SYNC_CRON, tz: INDEX_SYNC_TIMEZONE },
      { name: INDEX_SYNC_JOB_NAME, data: { trigger: 'daily' } },
    );
    logInfo(
      'index-sync',
      `已连接 ${QUEUE_INDEX_SYNC}（每日 02:00 ${INDEX_SYNC_TIMEZONE}，concurrency=1，sync 超时 ${cfg.indexSync.timeoutMs}ms）`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}
