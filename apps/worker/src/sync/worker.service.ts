import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import {
  QUEUE_SVN_SYNC,
  SVN_TIMEOUT_MS,
  assertMasterKeyUsable,
  createCredentialCipher,
  loadPlatformConfig,
  type SvnSyncJobData,
} from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { createCodegraphClient } from '@kb/codegraph-client';
import { DATA_SOURCE } from '@kb/db';
import { SvnSyncProcessor } from './svn-sync.processor';
import { writeAudit } from './audit';

@Injectable()
export class SyncWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    await assertMasterKeyUsable(this.ds, cfg.masterKey);   // 拒启语义与 api 一致
    const cipher = cfg.masterKey ? createCredentialCipher(cfg.masterKey) : null;
    const processor = new SvnSyncProcessor(this.ds, cipher, new SvnClient(), createCodegraphClient(), cfg.productsRoot);

    this.worker = new Worker<SvnSyncJobData>(
      QUEUE_SVN_SYNC,
      // 队列路径（管理端 sync/import/reindex、历史页自动回源）**不推进 last_synced_rev**：
      // 游标是 watch 的发现凭据，由 watch 下一轮把 (before, after] 交给影响面→通知→评审。
      // 这里推进游标会让那些 revision 变成 watch 眼里的「空转」而永久丢失（详见 SvnSyncProcessor.SyncRunOptions）。
      (job) => processor.process(job, { advanceCursor: false }),
      { connection: { host: cfg.redis.host, port: cfg.redis.port }, concurrency: 1, lockDuration: SVN_TIMEOUT_MS + 60_000 },
    );
    this.worker.on('failed', async (job, err) => {
      if (!job) return;
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade < attempts) {
        console.warn(`[worker] 项目任务 ${job.id} 第 ${job.attemptsMade} 次失败，将重试：${err.message}`);
        return;
      }
      // 重试耗尽 → 终态 error + 审计（设计第 5 节失败语义）
      const { projectId } = job.data;
      try {
        await this.ds.getRepository(ProjectEntity).update(projectId, { status: 'error', errorMsg: err.message.slice(0, 500) });
        await writeAudit(this.ds, projectId, 'svn', 'error', { phase: 'final', message: err.message.slice(0, 300) });
        console.error(`[worker] 项目 ${projectId} 同步最终失败：${err.message}`);
      } catch (e) {
        console.error(`[worker] 终态回写失败：${String(e)}`);
      }
    });
    this.worker.on('error', (err) => console.error(`[worker] worker 异常：${err.message}`));
    console.log(`[worker] 已连接 BullMQ 队列 ${QUEUE_SVN_SYNC}（concurrency=1，无 watch）`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
