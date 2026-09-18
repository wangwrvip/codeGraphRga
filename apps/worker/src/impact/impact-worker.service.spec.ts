import { describe, expect, it } from 'vitest';
import type { Queue } from 'bullmq';
import type { NotifyJobData, ReviewJobData } from '@kb/shared';
import { downstreamRouter } from './impact-worker.service';

/**
 * 下游路由（生产装配件）：ImpactDeps2.queue 是单条 Queue，而 notify/review 分属两条队列。
 * 这里只测「按 job 名分流」这一件事——未知 job 名必须抛错，不能静默落到 notify（那会让
 * 「评审没建、通知重复」这类错配变成无信号故障）。
 */

interface FakeQueue {
  tag: string;
  added: Array<{ name: string; data: unknown; opts: unknown }>;
  add(name: string, data: unknown, opts?: unknown): Promise<string>;
}

const fakeQueue = (tag: string): FakeQueue => {
  const q: FakeQueue = {
    tag,
    added: [],
    add(name, data, opts) {
      q.added.push({ name, data, opts });
      return Promise.resolve(`${tag}:${name}`);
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
});
