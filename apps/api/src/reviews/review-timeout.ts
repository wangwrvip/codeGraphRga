import type { Queue } from 'bullmq';
import type { ReviewEntity } from '@kb/db';
import { logWarn, reviewTimeoutJobId, type ReviewTimeoutJobData, type ReviewTimeoutPhase } from '@kb/shared';
import type { ReviewTimeoutRemover } from './types';

/** 一条评审恒定有两个延迟任务：提醒评审人、超时升级提醒 admin（见 dto.ts 的 jobId 契约） */
const PHASES: readonly ReviewTimeoutPhase[] = ['remind', 'escalate'];

/**
 * 真实的「终态取消超时任务」实现（替换 T12 在 ReviewsModule 里绑的 no-op）。
 *
 * 两个 job 由 jobId 定点移除——**阶段进 jobId** 就是为了这里不必额外持久化任何 jobId，
 * 评审 id 即可重算出两个键。任一阶段失败不能连累另一个：**逐个 try/catch**，否则
 * remind 的偶发失败会顺手把 escalate 留在队列里，几小时后炸出一次「已定稿评审的超时升级」。
 *
 * 只用于延迟任务：评审到达终态时它们必然还在 `delayed` 状态（没到点），`Job.remove()` 安全。
 */
export function createTimeoutRemover(queue: Queue<ReviewTimeoutJobData>): ReviewTimeoutRemover {
  return async (review: ReviewEntity) => {
    for (const phase of PHASES) {
      const jobId = reviewTimeoutJobId(review.id, phase);
      try {
        const job = await queue.getJob(jobId);
        if (job) await job.remove();
      } catch (e) {
        logWarn(
          'reviews',
          `移除 review-timeout 任务 ${jobId} 失败：${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  };
}
