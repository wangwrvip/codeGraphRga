import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  INDEX_SYNC_CRON,
  INDEX_SYNC_JOB_NAME,
  INDEX_SYNC_SCHEDULER_ID,
  INDEX_SYNC_TIMEZONE,
  QUEUE_INDEX_SYNC,
} from '@kb/shared';
import { runDailyIndexSyncJob } from './index-sync-worker.service';

/**
 * 每日索引队列的接线与调度契约（TASK-053）。
 *
 * onModuleInit 会起真实 BullMQ Worker/连接 Redis，测试里不能用行为测试直接跑它；
 * 因此按本仓既有口径：job 入口做行为断言，「谁调用它 / 调度参数 / 装配」做源码断言。
 */
describe('IndexSyncWorkerService 接线（TASK-053）', () => {
  const src = readFileSync(join(__dirname, 'index-sync-worker.service.ts'), 'utf8');
  const appModule = readFileSync(join(__dirname, '..', 'app.module.ts'), 'utf8');

  it('job 入口直接调用 IndexSyncProcessor.runDaily（每日扫描 dirty 项目）', async () => {
    const runDaily = vi.fn(async () => ({ checked: 0, synced: 0, skipped: 0, failed: 0 }));
    await runDailyIndexSyncJob({ runDaily });
    expect(runDaily).toHaveBeenCalledTimes(1);
  });

  it('使用独立队列 index-sync、concurrency=1，并注册每日 02:00 Asia/Shanghai 调度', () => {
    expect(QUEUE_INDEX_SYNC).toBe('index-sync');
    expect(INDEX_SYNC_CRON).toBe('0 2 * * *');
    expect(INDEX_SYNC_TIMEZONE).toBe('Asia/Shanghai');
    expect(INDEX_SYNC_SCHEDULER_ID).toBe('index-sync:daily');
    expect(INDEX_SYNC_JOB_NAME).toBe('daily-index-sync');

    expect(src).toMatch(/new Queue<IndexSyncJobData>\(QUEUE_INDEX_SYNC/);
    expect(src).toMatch(/new Worker<IndexSyncJobData>\([\s\S]*?QUEUE_INDEX_SYNC[\s\S]*?concurrency:\s*1/);
    expect(src).toMatch(/upsertJobScheduler\(\s*INDEX_SYNC_SCHEDULER_ID,\s*\{\s*pattern:\s*INDEX_SYNC_CRON,\s*tz:\s*INDEX_SYNC_TIMEZONE\s*\}/);
    expect(appModule).toMatch(/IndexSyncWorkerService/);
  });

  it('sync/build 超时分别走 KB_INDEX_SYNC_TIMEOUT_MS 与 KB_INDEX_BUILD_TIMEOUT_MS（默认 4h）传入 codegraph 客户端', () => {
    expect(src).toMatch(/buildTimeoutMs:\s*cfg\.indexBuild\.timeoutMs/);
    expect(src).toMatch(/syncTimeoutMs:\s*cfg\.indexSync\.timeoutMs/);
  });

  it('关闭时先关 Worker 再关 Queue', () => {
    expect(src).toMatch(/onModuleDestroy[\s\S]*?await this\.worker\?\.close\(\);[\s\S]*?await this\.queue\?\.close\(\);/);
  });
});
