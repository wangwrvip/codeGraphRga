import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { QUEUE_REVIEW, QUEUE_REVIEW_TIMEOUT, type ReviewJobData, type ReviewTimeoutJobData } from '@kb/shared';
import { dispatchReviewJob, dispatchTimeoutJob } from './review-worker.service';
import type { ReviewProcessor, ReviewRunResult } from './review.processor';
import type { TimeoutProcessor } from './timeout.processor';

/**
 * review-worker 的生产装配件：两条队列的 job 入口 + 「谁在消费它们」的接线。
 *
 * 为什么后者也要断言：`QUEUE_REVIEW` 从 T8 起就有生产端（impact 处理器投递），消费端直到
 * T13 才出现；若 AppModule 漏登记本服务，**不会有任何测试变红**——评审永远不建、通知永远
 * 不发，而整套单测照绿。这类「交付物无人接线」在本 change 已出现过两次（T7 的 ImpactPanel、
 * T12 的 REMOVER provider），故这里用与 notify.processor.spec「归口纪律」同款的源码断言把它钉住。
 */

const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8');

const result: ReviewRunResult = { created: [1], existing: [], skipped: false };

describe('dispatchReviewJob：载荷校验', () => {
  it('载荷完整 → 原样交给 runBatch', async () => {
    const runBatch = vi.fn(async () => result);
    const processor = { runBatch } as unknown as ReviewProcessor;

    await expect(
      dispatchReviewJob(processor, { data: { projectId: 7, revisions: [101, 102], batchId: 'b-1' } }),
    ).resolves.toEqual(result);
    // 第 4 参恒传（老载荷 manual 归一为 false，不落 undefined）：runBatch 的开关闸判定不用辨空
    expect(runBatch).toHaveBeenCalledWith(7, [101, 102], 'b-1', { manual: false });
  });

  it('载荷带 manual: true → 透传给 runBatch（历史页「加入评审」的手动批次）', async () => {
    const runBatch = vi.fn(async () => result);
    const processor = { runBatch } as unknown as ReviewProcessor;

    await dispatchReviewJob(processor, {
      data: { projectId: 7, revisions: [101], batchId: 'manual-r101', manual: true },
    });
    expect(runBatch).toHaveBeenCalledWith(7, [101], 'manual-r101', { manual: true });
  });

  it('载荷非法 → 抛错（不静默算空批次）', async () => {
    const runBatch = vi.fn(async () => result);
    const processor = { runBatch } as unknown as ReviewProcessor;

    await expect(dispatchReviewJob(processor, { data: { revisions: [1], batchId: 'b' } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchReviewJob(processor, { data: { projectId: 7, revisions: 1, batchId: 'b' } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchReviewJob(processor, { data: { projectId: 7, revisions: [1], batchId: 7 } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchReviewJob(processor, {})).rejects.toThrow(/载荷非法/);
    expect(runBatch).not.toHaveBeenCalled();
  });
});

describe('dispatchTimeoutJob：载荷校验', () => {
  it('载荷完整 → 转成 run(reviewId, escalate)', async () => {
    const run = vi.fn(async () => undefined);
    const processor = { run } as unknown as TimeoutProcessor;
    const data: ReviewTimeoutJobData = { reviewId: 9, escalate: true };

    await expect(dispatchTimeoutJob(processor, { data })).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledWith(9, true);
  });

  it('载荷非法（缺 reviewId / reviewId 非数字 / escalate 非布尔）→ 抛错，不静默当作「没有可提醒的」', async () => {
    const run = vi.fn(async () => undefined);
    const processor = { run } as unknown as TimeoutProcessor;

    await expect(dispatchTimeoutJob(processor, { data: { escalate: false } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchTimeoutJob(processor, { data: { reviewId: '9', escalate: false } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchTimeoutJob(processor, { data: { reviewId: 9 } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchTimeoutJob(processor, { data: { reviewId: 9, escalate: 'no' } })).rejects.toThrow(/载荷非法/);
    await expect(dispatchTimeoutJob(processor, {})).rejects.toThrow(/载荷非法/);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('评审链路的消费端接线（交付物无人接线 = 静默失效）', () => {
  it('app.module 登记了 ReviewWorkerService', () => {
    const src = read('../app.module.ts');
    expect(src).toMatch(/ReviewWorkerService/);
  });

  it('本服务消费两条队列：QUEUE_REVIEW（建评审）与 QUEUE_REVIEW_TIMEOUT（超时提醒）', () => {
    const src = read('./review-worker.service.ts');
    expect(src).toMatch(/new Worker\(\s*QUEUE_REVIEW\b/);
    expect(src).toMatch(/new Worker\(\s*QUEUE_REVIEW_TIMEOUT\b/);
    expect(src).toMatch(/dispatchReviewJob/);
    expect(src).toMatch(/dispatchTimeoutJob/);
  });

  it('生产装配把 AI 初审队列接上真实队列（T19）：留 null 会让开 AI 的项目静默没有 AI 意见', () => {
    const src = read('./review-worker.service.ts');
    // T13 起这里曾是 `aiQueue: null` 的占位断言（那时投出去也没人消费）；T19 接上真实队列后，
    // 断言反过来钉「不许再退化成 null」——退化的话评审照建、AI 初审永不发生，整套用例照绿
    expect(src).not.toMatch(/aiQueue:\s*null/);
    expect(src).toMatch(/new Queue\(\s*QUEUE_AI_REVIEW\b/);
    expect(src).toMatch(/aiQueue:\s*this\.aiQueue/);
  });

  it('两条队列名与 shared 的常量同源（不得就地硬编码字符串）', () => {
    expect(QUEUE_REVIEW).toBe('commit-review');
    expect(QUEUE_REVIEW_TIMEOUT).toBe('review-timeout');
    const src = read('./review-worker.service.ts');
    // 队列名只允许来自 @kb/shared 常量：构造队列/消费者时不得出现字面量队列名
    // （日志标签里的 'review-timeout' 是另一回事，故断言锚在 new Queue/new Worker 的实参上）
    expect(src).toMatch(/@kb\/shared/);
    expect(src).not.toMatch(/new (Queue|Worker)\(\s*'/);
  });

  it('ReviewJobData / ReviewTimeoutJobData 载荷形状与 impact 处理器投递的一致', () => {
    const data: ReviewJobData = { projectId: 7, revisions: [101], batchId: 'b-1' };
    const timeout: ReviewTimeoutJobData = { reviewId: 1, escalate: false };
    expect(Object.keys(data).sort()).toEqual(['batchId', 'projectId', 'revisions']);
    expect(Object.keys(timeout).sort()).toEqual(['escalate', 'reviewId']);
  });
});
