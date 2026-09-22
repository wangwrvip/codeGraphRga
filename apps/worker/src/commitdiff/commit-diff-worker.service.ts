import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '@kb/db';
import {
  QUEUE_COMMIT_DIFF, assertMasterKeyUsable, createCredentialCipher, loadPlatformConfig,
  type CommitDiffJobData,
} from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { processCommitDiff } from './commit-diff.processor';

/**
 * 历史页 diff 按需落库 worker：持有 `QUEUE_COMMIT_DIFF` 的消费者。
 *
 * 装配位置与 Watch/Impact/Review 等 WorkerService 同理：processCommitDiff 的构造参数
 * （ds/svn/cipher）不是可注入 token，注册成 provider 会启动期 DI 解析失败——由本服务
 * 装配并持有，app.module 只登记服务本身。
 *
 * attempts=1：拉取失败已在 processor 内落 commit_diffs 的 error 行（带冷却窗），BullMQ
 * 重试只会把同一个失败重复写行——限流职责在 error 行冷却窗，不在队列重试。
 */
@Injectable()
export class CommitDiffWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    await assertMasterKeyUsable(this.ds, cfg.masterKey);
    const cipher = cfg.masterKey ? createCredentialCipher(cfg.masterKey) : null;
    const deps = { ds: this.ds, svn: new SvnClient(), cipher };
    this.worker = new Worker(QUEUE_COMMIT_DIFF, (job) => processCommitDiff(deps, job.data), {
      connection: cfg.redis,
      // 全平台既有队列的统一纪律：并发 1（svn 连接与工作副本的串行化语义）
      concurrency: 1,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
