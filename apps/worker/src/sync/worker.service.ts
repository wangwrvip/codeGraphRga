import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import {
  QUEUE_SVN_SYNC,
  SVN_TIMEOUT_MS,
  assertMasterKeyUsable,
  createCredentialCipher,
  loadPlatformConfig,
  logError,
  logInfo,
  logWarn,
  type SvnSyncJobData,
} from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { createCodegraphClient } from '@kb/codegraph-client';
import { DATA_SOURCE } from '@kb/db';
import { SvnSyncProcessor } from './svn-sync.processor';
import { runFileLastCommitBackfill } from './file-last-commit-backfill';
import { writeAudit } from './audit';

/**
 * 队列路径的 job 入口（`QUEUE_SVN_SYNC` 的唯一消费面）。
 *
 * 抽成具名导出是为了让「游标声明」这一行可测：`onModuleInit` 起真 Worker 会连默认 db（dev worker 就住在
 * 那里），测试里起不得，所以接线由 `worker.service.spec.ts` 做源码断言 + 本函数做行为断言。
 * 与 ImpactWorkerService/NotifyWorkerService/ReviewWorkerService 的 `dispatchXxxJob` 同一口径。
 */
export function runQueueSyncJob(
  processor: Pick<SvnSyncProcessor, 'process'>,
  job: Job<SvnSyncJobData>,
): Promise<void> {
  // 队列路径（管理端 sync/import/reindex、历史页自动回源）**不推进 last_synced_rev**：
  // 游标是 watch 的发现凭据，由 watch 下一轮把 (before, after] 交给影响面→通知→评审。
  // 这里推进游标会让那些 revision 变成 watch 眼里的「空转」而永久丢失（详见 SvnSyncProcessor.SyncRunOptions）。
  return processor.process(job, { advanceCursor: false });
}

@Injectable()
export class SyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    await assertMasterKeyUsable(this.ds, cfg.masterKey);   // 拒启语义与 api 一致
    const cipher = cfg.masterKey ? createCredentialCipher(cfg.masterKey) : null;
    const processor = new SvnSyncProcessor(this.ds, cipher, new SvnClient(), createCodegraphClient({
      buildTimeoutMs: cfg.indexBuild.timeoutMs,
      syncTimeoutMs: cfg.indexSync.timeoutMs,
    }), cfg.productsRoot);

    this.worker = new Worker<SvnSyncJobData>(
      QUEUE_SVN_SYNC,
      (job) => runQueueSyncJob(processor, job),
      { connection: { host: cfg.redis.host, port: cfg.redis.port }, concurrency: 1, lockDuration: SVN_TIMEOUT_MS + 60_000 },
    );
    this.worker.on('failed', async (job, err) => {
      if (!job) return;
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade < attempts) {
        logWarn('worker', `项目任务 ${job.id} 第 ${job.attemptsMade} 次失败，将重试：${err.message}`);
        return;
      }
      // 重试耗尽 → 终态 error + 审计（设计第 5 节失败语义）
      const { projectId } = job.data;
      try {
        await this.ds.getRepository(ProjectEntity).update(projectId, { status: 'error', errorMsg: err.message.slice(0, 500) });
        await writeAudit(this.ds, projectId, 'svn', 'error', { phase: 'final', message: err.message.slice(0, 300) });
        logError('worker', `项目 ${projectId} 同步最终失败：${err.message}`);
      } catch (e) {
        logError('worker', `终态回写失败：${String(e)}`);
      }
    });
    this.worker.on('error', (err) => logError('worker', `worker 异常：${err.message}`));
    // 存量回填：老项目在本次上线前累积的 commits 也要有 file_last_commits 行，否则要等下一次
    // 提交才显示最后提交信息。`void` 异步触发——回填绝不阻塞 Worker 就绪/队列消费，也不新增队列或 job。
    void this.backfillFileLastCommits(processor);
    logInfo('worker', `已连接 BullMQ 队列 ${QUEUE_SVN_SYNC}（concurrency=1，无 watch）`);
  }

  /** 启动期一次性回填最后提交索引：内部已按项目隔离失败，这里再兜一层，保证不影响同步。 */
  private async backfillFileLastCommits(processor: SvnSyncProcessor): Promise<void> {
    try {
      await runFileLastCommitBackfill(this.ds, processor);
    } catch (e) {
      logWarn('worker', `最后提交索引回填失败（不影响同步）：${String(e).slice(0, 300)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
