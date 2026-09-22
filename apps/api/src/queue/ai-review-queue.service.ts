import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  QUEUE_AI_REVIEW, loadPlatformConfig,
  type AiEngine, type AiReviewJobData,
} from '@kb/shared';

/**
 * ai-review 队列的 api 侧生产端（评审页「重新初审（换引擎对比）」的入队面）。
 * 模式照 CommitReviewQueueService：自持 Queue 实例（BullMQ 同名 Queue 多实例安全），
 * 固定 jobId 单飞行合并——进行中再点返回的是同一个 job，终态残留先移除再入队。
 *
 * jobId 固定 `ai-rerun:<id>:go`（拼成恰好 3 段冒号，满足 bullmq 自定义 id 限制；
 * **不能**用 `aiReviewJobId(reviewId)`——它是 2 段，`queue.add` 会直接抛
 * `Custom Id cannot contain :`）。自动路径（建评审即投）不设 jobId，与这里的
 * 重跑 job 互不干扰。
 *
 * 载荷 `engine` + `force: true`：worker 据此绕过 `done` 幂等闸并强制用该引擎，
 * 同引擎旧意见整组替换（见 `AiReviewJobData` 的契约注释）。
 */
@Injectable()
export class AiReviewQueueService implements OnModuleDestroy {
  private readonly queue: Queue<AiReviewJobData>;

  constructor() {
    const cfg = loadPlatformConfig(process.cwd());
    this.queue = new Queue<AiReviewJobData>(QUEUE_AI_REVIEW, {
      connection: { host: cfg.redis.host, port: cfg.redis.port },
    });
  }

  /** 用指定引擎重跑一笔评审的 AI 初审；返回幂等 jobId */
  async enqueueRerun(reviewId: number, engine: AiEngine): Promise<string> {
    const jobId = `ai-rerun:${reviewId}:go`;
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
    await this.queue.add(QUEUE_AI_REVIEW, { reviewId, engine, force: true }, {
      jobId,
      // 初审是数据库级副作用（替换 AI 评论、写 ai_state），值得有限重试；
      // 耗尽后靠用户再点一次（端点幂等：重置状态 + 同 jobId）
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: 3_600, count: 100 },
      removeOnFail: { age: 86_400 },
    });
    return jobId;
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }
}
