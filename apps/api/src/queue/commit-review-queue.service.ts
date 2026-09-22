import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  QUEUE_REVIEW, reviewJobId, loadPlatformConfig,
  type ReviewJobData,
} from '@kb/shared';

/**
 * commit-review 队列的 api 侧生产端（历史页「加入评审」的入队面）。
 * 模式照 SyncQueueService/CommitDiffQueueService：自持 Queue 实例（BullMQ 同名 Queue
 * 多实例安全），同一 (project,revision) 单飞行合并——进行中再点返回的是同一个 jobId，
 * 终态的残留 job 先移除再入队。
 *
 * 载荷 `manual: true`：worker 的 runBatch 据此跳过 auto_review 开关闸（手动加入是用户
 * 在历史页上的明确意志），其余流程与自动批次完全一致（路由指派 → 建评审 → 变更文件
 * 落库 → 超时提醒 → AI 初审入队），见 ReviewJobData 的契约注释。
 *
 * batchId 固定 `manual-r<rev>`（拼进 jobId 成恰好 3 段冒号，满足 bullmq 自定义 id 限制）：
 * 同一提交的重复点击天然合并；评审建好后 api 端点按 (project_id,revision) 唯一约束短路，
 * 不会走到这里。
 */
@Injectable()
export class CommitReviewQueueService implements OnModuleDestroy {
  private readonly queue: Queue<ReviewJobData>;

  constructor() {
    const cfg = loadPlatformConfig(process.cwd());
    this.queue = new Queue<ReviewJobData>(QUEUE_REVIEW, {
      connection: { host: cfg.redis.host, port: cfg.redis.port },
    });
  }

  /** 手动把一个 revision 加入评审；返回幂等 jobId */
  async enqueueManualReview(projectId: number, revision: number): Promise<string> {
    const batchId = `manual-r${revision}`;
    const jobId = reviewJobId(projectId, batchId);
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
    await this.queue.add(QUEUE_REVIEW, { projectId, revisions: [revision], batchId, manual: true }, {
      jobId,
      // 与 watch 链路的生产端（impact.processor enqueueDownstream）同款重试语义（3 次/指数退避）：
      // 建评审是数据库级副作用，值得有限重试；耗尽后靠用户再点一次（端点幂等）
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: 86_400, count: 200 },
      removeOnFail: { age: 86_400 },
    });
    return jobId;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}
