import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import { syncJobId, type SvnSyncJobData } from '@kb/shared';
import { runQueueSyncJob } from './worker.service';

/**
 * 队列路径的**游标声明接线**（N1 收口的最后一环）。
 *
 * `SyncWorkerService.onModuleInit` 是 `QUEUE_SVN_SYNC` 的唯一消费者，也就是「管理端 sync/import/reindex
 * + 历史页自动回源」全部落到的那一行。它必须传 `{ advanceCursor: false }`：一旦退回裸
 * `processor.process(job)`，这些路径又会推进 `last_synced_rev`，watch 下一轮就把整批 revision 当空转
 * 静默丢弃（不建影响面、不通知、不建评审，也不写审计）—— 正是本 change 的 N1。
 *
 * 这一行**没法用行为测试覆盖接线本身**：`onModuleInit` 会真起一个 BullMQ Worker，且连的是默认 db
 * （dev worker 正住在那里），测试里起它会真去消费生产队列。所以照本仓 `review-detail-wiring.spec.ts` 的
 * 既有口径：入口函数做行为断言、「谁调用它」做源码断言 —— 拆掉接线必然变红，且不需要任何 Redis。
 */
describe('队列路径的游标声明（接线纪律）', () => {
  const src = readFileSync(join(__dirname, 'worker.service.ts'), 'utf8');

  it('入口函数显式声明 advanceCursor=false（游标归 watch，队列路径只把工作副本追平）', async () => {
    const job = { id: syncJobId(7), data: { projectId: 7, mode: 'auto' } } as Job<SvnSyncJobData>;
    const process = vi.fn(async () => undefined);

    await runQueueSyncJob({ process }, job);

    expect(process).toHaveBeenCalledWith(job, { advanceCursor: false });
  });

  it('Worker 的回调真的走那个入口函数，而不是退回裸调 processor.process(job)', () => {
    expect(src).toMatch(/\(job\)\s*=>\s*runQueueSyncJob\(processor,\s*job\)/);
    expect(src).not.toMatch(/processor\.process\(job\)/);
  });

  // 存量回填：老项目在本次上线前累积的 commits 也要有 file_last_commits 行，
  // 否则要等下一次提交才显示最后提交信息。回填必须 `void` 异步触发——
  // 一旦 await，Worker 就绪会被全库回填（大库可达分钟级）阻塞，队列消费停摆。
  it('启动时异步触发最后提交索引回填，不阻塞 Worker 就绪', () => {
    expect(src).toMatch(/void this\.backfillFileLastCommits\(processor\)/);
    expect(src).toMatch(/runFileLastCommitBackfill\(this\.ds, processor\)/);
  });

  it('TASK-054：三个 worker 装配 codegraph 客户端时都传入全量构建超时（cfg.indexBuild.timeoutMs）', () => {
    // reindex/首次建索引可能跑在全量构建窗口（默认 4h）；任一路漏传就会退回客户端默认值，
    // 所以三条装配路径逐条钉住。index-sync 的 sync 超时由自身 spec 断言。
    const watchSrc = readFileSync(join(__dirname, '..', 'watch', 'watch-worker.service.ts'), 'utf8');
    const indexSyncSrc = readFileSync(join(__dirname, 'index-sync-worker.service.ts'), 'utf8');
    expect(src).toMatch(/createCodegraphClient\(\{\s*buildTimeoutMs:\s*cfg\.indexBuild\.timeoutMs/);
    expect(watchSrc).toMatch(/createCodegraphClient\(\{\s*buildTimeoutMs:\s*cfg\.indexBuild\.timeoutMs/);
    expect(indexSyncSrc).toMatch(/createCodegraphClient\(\{\s*buildTimeoutMs:\s*cfg\.indexBuild\.timeoutMs/);
  });
});
