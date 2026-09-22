import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  QUEUE_COMMIT_DIFF, commitDiffJobId, loadPlatformConfig,
  type CommitDiffJobData,
} from '@kb/shared';

/**
 * commit-diff 队列的 api 侧生产端（历史页「查看 diff / 对比」按需落库的入队面）。
 * 模式照 SyncQueueService：自持 Queue 实例（BullMQ 同名 Queue 多实例安全），
 * 同一 (project,kind,from,to) 单飞行合并——进行中再点返回的是同一个 jobId，
 * 完成的残留 job 先移除再入队。
 */
@Injectable()
export class CommitDiffQueueService implements OnModuleDestroy {
  private readonly queue: Queue<CommitDiffJobData>;

  constructor() {
    const cfg = loadPlatformConfig(process.cwd());
    this.queue = new Queue<CommitDiffJobData>(QUEUE_COMMIT_DIFF, {
      connection: { host: cfg.redis.host, port: cfg.redis.port },
    });
  }

  async enqueueCommitDiff(
    projectId: number,
    kind: 'rev' | 'range',
    fromRev: number,
    toRev: number,
    path?: string,
  ): Promise<string> {
    const jobId = commitDiffJobId(projectId, kind, fromRev, toRev, path);
    const existing = await this.queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'active' || state === 'waiting' || state === 'delayed') return jobId;
      try {
        await existing.remove();
      } catch {
        const again = await this.queue.getJob(jobId);
        const s2 = again ? await again.getState() : 'missing';
        if (s2 === 'active' || s2 === 'waiting' || s2 === 'delayed') return jobId;
      }
    }
    await this.queue.add(QUEUE_COMMIT_DIFF, { projectId, kind, fromRev, toRev, path }, {
      jobId,
      // 不做 BullMQ 重试：失败落 commit_diffs 的 error 行（冷却窗限流），窗口外由读路径重新入队
      attempts: 1,
      removeOnComplete: { age: 3600, count: 100 },
      removeOnFail: { age: 3600 },
    });
    return jobId;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}
