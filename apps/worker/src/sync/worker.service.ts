import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Job, Worker } from 'bullmq';
import type { DataSource } from 'typeorm';
import { QUEUE_SVN_SYNC, SVN_TIMEOUT_MS, assertMasterKeyUsable, loadPlatformConfig } from '@kb/shared';
import { DATA_SOURCE } from '@kb/db';

@Injectable()
export class SyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    await assertMasterKeyUsable(this.ds, cfg.masterKey);
    this.worker = new Worker(
      QUEUE_SVN_SYNC,
      async (job: Job) => {
        // T10 填充真实管道；本任务先记录任务即可
        console.log(`[worker] 收到任务 ${job.id} ${JSON.stringify(job.data)}`);
      },
      {
        connection: { host: cfg.redis.host, port: cfg.redis.port },
        concurrency: 1,
        lockDuration: SVN_TIMEOUT_MS + 60_000,
      },
    );
    this.worker.on('failed', (job, err) => console.error(`[worker] 任务失败 ${job?.id}: ${err.message}`));
    console.log(`[worker] 已连接 BullMQ 队列 ${QUEUE_SVN_SYNC}`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
