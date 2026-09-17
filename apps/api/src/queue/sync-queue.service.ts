import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  QUEUE_SVN_SYNC,
  SVN_BACKOFF_DELAY_MS,
  SVN_RETRY_ATTEMPTS,
  loadPlatformConfig,
  syncJobId,
  type SvnSyncJobData,
} from '@kb/shared';

@Injectable()
export class SyncQueueService implements OnModuleDestroy {
  private readonly queue: Queue<SvnSyncJobData>;

  constructor() {
    const cfg = loadPlatformConfig(process.cwd());
    this.queue = new Queue<SvnSyncJobData>(QUEUE_SVN_SYNC, {
      connection: { host: cfg.redis.host, port: cfg.redis.port },
    });
  }

  /** 同项目单飞行：进行中再触发自动合并（返回同一 jobId），完成的残留 job 先移除再入队 */
  async enqueueSync(projectId: number, mode: 'auto' | 'reindex' = 'auto'): Promise<string> {
    const jobId = syncJobId(projectId);
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'active' || state === 'waiting' || state === 'delayed') return jobId;
      await existing.remove();
    }
    await this.queue.add(QUEUE_SVN_SYNC, { projectId, mode }, {
      jobId,
      attempts: SVN_RETRY_ATTEMPTS,
      backoff: { type: 'exponential', delay: SVN_BACKOFF_DELAY_MS },
      removeOnComplete: { age: 24 * 3600, count: 200 },
      removeOnFail: { age: 24 * 3600 },
    });
    return jobId;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}
