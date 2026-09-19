import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';
import type { NotifyJobData, ReviewJobData } from '@kb/shared';
import { downstreamRouter, dispatchImpactBatch } from './impact-worker.service';

/**
 * 下游路由（生产装配件）：ImpactDeps2.queue 是单条 Queue，而 notify/review 分属两条队列。
 * 这里只测「按 job 名分流」这一件事——未知 job 名必须抛错，不能静默落到 notify（那会让
 * 「评审没建、通知重复」这类错配变成无信号故障）。
 */

interface FakeQueue {
  tag: string;
  added: Array<{ name: string; data: unknown; opts: unknown }>;
  add(name: string, data: unknown, opts?: unknown): Promise<string>;
  /** 查重放（D2 下游）用：记录查询过的 jobId，并按预置状态回一个既有 job */
  asked: string[];
  removed: string[];
  state?: string;
  getJob(jobId: string): Promise<{ getState(): Promise<string>; remove(): Promise<void> } | undefined>;
}

const fakeQueue = (tag: string, state?: string): FakeQueue => {
  const q: FakeQueue = {
    tag,
    added: [],
    asked: [],
    removed: [],
    state,
    add(name, data, opts) {
      q.added.push({ name, data, opts });
      return Promise.resolve(`${tag}:${name}`);
    },
    getJob(jobId) {
      q.asked.push(jobId);
      if (q.state === undefined) return Promise.resolve(undefined);
      return Promise.resolve({
        getState: async () => q.state as string,
        remove: async () => {
          q.removed.push(jobId);
        },
      });
    },
  };
  return q;
};

describe('downstreamRouter：按 job 名分流到 notify / review 队列', () => {
  const build = (): { router: Queue<NotifyJobData | ReviewJobData>; notify: FakeQueue; review: FakeQueue } => {
    const notify = fakeQueue('notify');
    const review = fakeQueue('review');
    const router = downstreamRouter(
      notify as unknown as Queue<NotifyJobData>,
      review as unknown as Queue<ReviewJobData>,
    );
    return { router, notify, review };
  };

  it("'review' 落到 review 队列、'notify' 落到 notify 队列（载荷与 opts 原样透传）", async () => {
    const { router, notify, review } = build();
    const data = { projectId: 7, revisions: [4], batchId: 'b1' };
    const opts = { jobId: 'review:7:b1' };

    expect(await router.add('review', data, opts)).toBe('review:review');
    expect(await router.add('notify', data, opts)).toBe('notify:notify');
    expect(review.added).toEqual([{ name: 'review', data, opts }]);
    expect(notify.added).toEqual([{ name: 'notify', data, opts }]);
  });

  it('未知 job 名 → 抛错（不静默落到 notify）', async () => {
    const { router, notify } = build();

    await expect(router.add('aily', { projectId: 7, revisions: [4], batchId: 'b1' }, {})).rejects.toThrow(/未知 job 名/);
    expect(notify.added).toEqual([]);
  });

  /**
   * `getJob` 这一面是 D2 补下游时新增的：处理器入队前要查同 jobId 的既有 job（completed/failed 必须
   * remove 后重投，在途才是真幂等）。它与 `add` 是同一件事的两个面 —— add 按 **job 名**分流，
   * getJob 只能按 **jobId 前缀**分流（notifyJobId/reviewJobId 的 3 段式格式由 @kb/shared 定死）。
   * 少了这一面，处理器那侧会拿到 `this.queue.getJob is not a function`（全链路静默不投递）——
   * 所以这里必须把它钉住。
   */
  it('getJob 按 jobId 前缀分流：notify: 走 notify 队列、review: 走 review 队列', async () => {
    const { router, notify, review } = build();

    expect(await router.getJob('notify:7:b1')).toBeUndefined();
    expect(await router.getJob('review:7:b1')).toBeUndefined();
    expect(notify.asked).toEqual(['notify:7:b1']);
    expect(review.asked).toEqual(['review:7:b1']);
  });

  it('getJob 透传真实 job（状态与 remove 都落在对应队列上）', async () => {
    const notify = fakeQueue('notify', 'completed');
    const review = fakeQueue('review');
    const router = downstreamRouter(
      notify as unknown as Queue<NotifyJobData>,
      review as unknown as Queue<ReviewJobData>,
    );

    const job = await router.getJob('notify:7:b1');
    expect(await job?.getState()).toBe('completed');
    await job?.remove();
    expect(notify.removed).toEqual(['notify:7:b1']);
  });

  it('jobId 前缀未知 → 抛错（返回 undefined 会把「查重放」退化成「永远当新 job 投」）', async () => {
    const { router } = build();

    await expect(router.getJob('aily:7:b1')).rejects.toThrow(/未知 jobId/);
  });
});

/**
 * `dispatchImpactBatch`：把 `job.attemptsMade` 传进下游投递决策。
 *
 * 下游那一跳必须能区分两种「同一个 jobId 再投一次」：
 * - **运维重放**（人删掉旧 job 后新投一个）⇒ 新 job 的 `attemptsMade === 0` ⇒ 下游已 completed 时要
 *   `remove()` 后重投，否则重放永远不生效；
 * - **BullMQ 自动重试**（同一个 job 再执行）⇒ `attemptsMade > 0` ⇒ 下游已 completed 说明用户**已经收到**，
 *   再投一次就是用户可见的重复通知 —— 这正是本 change 反复防的聚合轰炸失败模式。
 *
 * 这一层没法用集成用例覆盖「Worker 有没有把 attemptsMade 传进来」：集成用例直接调
 * `dispatchImpactBatch`。所以入口函数做行为断言、「谁调用它」做源码断言（同 worker.service.spec.ts 口径）。
 */
describe('dispatchImpactBatch：attemptsMade 必须传进下游投递决策', () => {
  const src = readFileSync(join(__dirname, 'impact-worker.service.ts'), 'utf8');
  const job = (attemptsMade: number) => ({ data: { projectId: 7, revisions: [4], batchId: 'b1' }, attemptsMade });

  it('首投（attemptsMade=0）→ attempt:0（重放语义：下游 completed 要重投）', async () => {
    const runBatch = vi.fn(async () => 1);

    await dispatchImpactBatch({ runBatch }, job(0));

    expect(runBatch).toHaveBeenCalledWith(7, [4], 'b1', { attempt: 0 });
  });

  it('自动重试（attemptsMade=2）→ attempt:2（下游已 completed 不得重投，否则用户收到重复通知）', async () => {
    const runBatch = vi.fn(async () => 1);

    await dispatchImpactBatch({ runBatch }, job(2));

    expect(runBatch).toHaveBeenCalledWith(7, [4], 'b1', { attempt: 2 });
  });

  it('载荷非法 → 抛错且不调 runBatch（沿用原校验，不静默算空）', async () => {
    const runBatch = vi.fn(async () => 1);

    await expect(dispatchImpactBatch({ runBatch }, { data: { projectId: 7 }, attemptsMade: 0 })).rejects.toThrow(/载荷非法/);
    expect(runBatch).not.toHaveBeenCalled();
  });

  it('Worker 的回调真的走 dispatchImpactBatch（否则 attemptsMade 永远进不来，重试重复通知会回归）', () => {
    expect(src).toMatch(/\(job\)\s*=>\s*dispatchImpactBatch\(/);
    // 回调不得绕开入口直接调 runBatch（那样 attemptsMade 就丢了）；dispatchImpactBatch 自己那次调用不受影响
    expect(src).not.toMatch(/=>\s*(this\.processor!?|impactProcessor)\.runBatch\(/);
  });
});
