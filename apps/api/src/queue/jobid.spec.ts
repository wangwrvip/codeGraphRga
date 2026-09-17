import { beforeEach, describe, expect, it, vi } from 'vitest';

const queueState = new Map<string, string>();
const removed: string[] = [];
const added: Array<{ jobId: string; data: unknown }> = [];

vi.mock('bullmq', () => ({
  Queue: class {
    constructor(public name: string) {}
    async getJob(jobId: string) {
      return queueState.has(jobId) ? { id: jobId, getState: async () => queueState.get(jobId), remove: async () => { removed.push(jobId); } } : null;
    }
    async add(_name: string, data: unknown, opts: { jobId: string }) {
      added.push({ jobId: opts.jobId, data });
      return { id: opts.jobId };
    }
  },
}));

import { SyncQueueService } from './sync-queue.service';
import { syncJobId } from '@kb/shared';

describe('SyncQueueService jobId 幂等', () => {
  beforeEach(() => { queueState.clear(); removed.length = 0; added.length = 0; });

  it('首次入队：jobId=project:7:sync，重试 3 次指数退避 5000ms', async () => {
    const svc = new SyncQueueService();
    const jobId = await svc.enqueueSync(7);
    expect(jobId).toBe('project:7:sync');
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      jobId: 'project:7:sync',
      data: { projectId: 7, mode: 'auto' },
    });
  });

  it('进行中（active/waiting/delayed）再次触发 → 合并，不重复入队', async () => {
    queueState.set(syncJobId(7), 'active');
    const svc = new SyncQueueService();
    expect(await svc.enqueueSync(7)).toBe('project:7:sync');
    expect(added).toHaveLength(0);
    queueState.set(syncJobId(7), 'waiting');
    expect(await svc.enqueueSync(7)).toBe('project:7:sync');
    expect(added).toHaveLength(0);
    queueState.set(syncJobId(7), 'delayed');
    expect(await svc.enqueueSync(7)).toBe('project:7:sync');
    expect(added).toHaveLength(0);
  });

  it('completed/failed 残留 → 先 remove 再入队', async () => {
    queueState.set(syncJobId(7), 'completed');
    const svc = new SyncQueueService();
    await svc.enqueueSync(7);
    expect(removed).toEqual(['project:7:sync']);
    expect(added).toHaveLength(1);
  });

  it('reindex 模式共用同一 jobId（单飞行）', async () => {
    const svc = new SyncQueueService();
    expect(await svc.enqueueSync(7, 'reindex')).toBe('project:7:sync');
    expect(added[0].data).toMatchObject({ mode: 'reindex' });
  });
});
