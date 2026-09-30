import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '@kb/db';
import {
  QUEUE_NOTIFY,
  assertMasterKeyUsable,
  createChannels,
  createCredentialCipher,
  loadPlatformConfig,
  logError,
  logInfo,
  logWarn,
  writeInboxToAdmins,
  type ChannelKind,
  type ChannelRow,
  type CredentialCipher,
  type NotifierChannel,
} from '@kb/shared';
import { NotifyProcessor, dispatchNotifyJob } from './notify.processor';
import { writeAudit } from '../sync/audit';

export interface NotifyWorkerDeps {
  /** 覆盖 cipher 来源（测试注入）；缺省按进程主密钥解析 */
  cipher?: CredentialCipher | null;
}

/** SQL 行（snake_case）→ createChannels 读的 camelCase 形状（ChannelRow 的结构化字段） */
function toEntity(r: Record<string, unknown>): ChannelRow {
  return {
    kind: String(r.kind),
    configEnc: String(r.config_enc),
    configIv: String(r.config_iv),
    configTag: String(r.config_tag),
    enabled: r.enabled === true,
  };
}

/**
 * worker 侧渠道装配：把某项目的 notification_channels 行 + 主密钥解出的 cipher
 * 交给 createChannels，得到「当前可用的渠道集合」。
 *
 * 归口在本服务的原因：主密钥只允许 api 加密 / worker 解密，解密点越少越好——
 * 让 T9/T10 的编排只依赖 `channelsFor(projectId)`，不必各自碰密文与主密钥。
 *
 * 失败语义：任何问题（未配主密钥、行解密失败、配置不合法）都只是「该渠道不可用」，
 * 返回的 Map 可能为空——**不抛错**，由上层降级站内信（站内信永远写入）。
 *
 * T10 追加：本服务同时是 `QUEUE_NOTIFY` 的**消费者**（装配 NotifyProcessor + Worker），
 * 理由与 WatchWorkerService/ImpactWorkerService 相同——Processor 的依赖（NotifyDeps）不是可注入
 * token，注册成 Nest provider 会在启动期 DI 解析失败。处理器与渠道装配在同一处持有，
 * 是因为 `channelsOf` 就是本服务的 `channelsFor`（不写第二份渠道装配）。
 *
 * 终态失败（重试耗尽）：写 `notify/error` 审计 + 给全部 admin 投 `level='alert'` 站内信
 * （告警不受静默限制，design §3.5），但**不改 projects.status**——通知投递失败不代表代码同步出了问题。
 */
@Injectable()
export class NotifyWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotifyWorkerService.name);
  private readonly deps: NotifyWorkerDeps;
  private worker?: Worker;

  /**
   * `deps` 必须标 `@Optional()`——**不是**风格问题，是启动期的硬约束：
   * `NotifyWorkerDeps` 是 interface，`emitDecoratorMetadata` 只会把它记成 `Object`，
   * Nest 拿 `Object` 当 token 去容器找 provider，找不到就在**实例化之前**抛
   * `UnknownDependenciesException`（有默认值 `= {}` 也救不了——异常早于 `new metatype(...)`）。
   * 生产侧从不传第二个参数（本服务在 AppModule 里是被容器构造的），所以它天然解析为
   * `undefined`，落到构造函数的默认 `{}`；`@Optional()` 只是把这个事实显式化：
   * 这个参数是**纯可选的测试注入点**，不进容器、不设令牌（改成具名 token + 默认 provider
   * 会把一个测试钩子升格成正式注入面，改动面比必要的大）。
   *
   * 回归探针：`apps/worker/test/app-module.int.spec.ts` 引导真实 AppModule 并断言编译成功；
   * 删掉这个 `@Optional()` 它立刻变红。
   */
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource, @Optional() deps: NotifyWorkerDeps = {}) {
    this.deps = deps;
  }

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    // 与 api/SyncWorkerService/WatchWorkerService/ImpactWorkerService 一致的拒启语义：
    // 主密钥缺失而有密文时，通知渠道会整片不可用（只走站内信），宁可在启动期就报错
    await assertMasterKeyUsable(this.ds, cfg.masterKey);

    const processor = new NotifyProcessor({
      ds: this.ds,
      channelsOf: (projectId) => this.channelsFor(projectId),
    });
    this.worker = new Worker(QUEUE_NOTIFY, (job) => dispatchNotifyJob(processor, job), {
      connection: cfg.redis,
      concurrency: 1, // 一个批次内含多渠道重试：并发只会让失败渠道互相放大（也更容易撞渠道侧限流）
    });
    this.worker.on('failed', (job, err) => void this.handleJobFailed(job, err));
    this.worker.on('error', (err) => logError('notify', `worker 异常：${err.message}`));
    logInfo('notify', `已连接 ${QUEUE_NOTIFY}（concurrency=1）`);
  }

  /**
   * 终态失败处理体（worker.on('failed') 的实体）：
   * - 重试未耗尽：只告警，不动任何状态（避免把「还会重试」误报成终态）；
   * - 重试耗尽：`notify/error` 审计（kind 留在 **notify 域**，不落进 T5 的 `kind='watch'` 告警幂等闸）
   *   + 给全部 admin 投 `level='alert'` 站内信；
   * - 项目已删 / 载荷无项目维度：只留日志（站内信与审计的外键都不成立）。
   * 失败路径自身再失败不能把 worker 打挂（与 WatchWorkerService/SyncWorkerService 同款兜底）。
   */
  async handleJobFailed(job: Job<unknown> | undefined, err: Error): Promise<void> {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < attempts) {
      logWarn('notify', `任务 ${job.id} 第 ${job.attemptsMade}/${attempts} 次失败，将重试：${err.message}`);
      return;
    }

    const { projectId, batchId } = (job.data ?? {}) as { projectId?: unknown; batchId?: unknown };
    if (typeof projectId !== 'number') {
      logError('notify', `任务 ${job.id} 终态失败（无项目维度）：${err.message}`);
      return;
    }
    const message = err.message.slice(0, 300);
    try {
      const rows = (await this.ds.query(`SELECT id, name FROM projects WHERE id=$1`, [projectId])) as Array<{
        id: number;
        name: string;
      }>;
      const project = rows[0];
      // 项目已删：sync_events 有外键、notifications 也没有收件对象，写入只会持续报错
      if (!project) {
        logError('notify', `项目 ${projectId} 不存在，跳过终态回写：${message}`);
        return;
      }
      await writeAudit(this.ds, projectId, 'notify', 'error', {
        phase: 'final',
        batchId: typeof batchId === 'string' ? batchId : null,
        message,
      });
      // 告警级站内信不走静默：投递失败本身就是要人立刻处理的事（design §3.5 的 alert 豁免）
      await writeInboxToAdmins(
        this.ds,
        projectId,
        `提交通知投递失败：${project.name}`,
        `项目「${project.name}」的一批提交通知在重试耗尽后仍未投递成功，收件人可能没有收到：${message}`,
        `/projects/${projectId}`,
        'alert',
      );
      logError('notify', `项目 ${projectId} 通知投递最终失败：${message}`);
    } catch (e) {
      logError('notify', `终态回写失败：${String(e)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }

  /** 当前进程可用的渠道集合；未配主密钥或该项目没有任何渠道时返回空 Map */
  async channelsFor(projectId: number): Promise<Map<ChannelKind, NotifierChannel>> {
    const cipher = 'cipher' in this.deps ? this.deps.cipher ?? null : this.cipherFromEnv();
    if (!cipher) {
      this.logger.warn('未配置 KB_MASTER_KEY，通知渠道不可用，仅写站内信');
      return new Map();
    }
    const raw = await this.ds.query(
      `SELECT id, project_id, kind, config_enc, config_iv, config_tag, masked_hint, enabled
         FROM notification_channels WHERE project_id=$1 AND enabled = true`,
      [projectId],
    );
    // 原始 SQL 行为 snake_case，createChannels 按实体口径读 camelCase——在此收口转换，
    // 免得上层（或将来新增的调用方）各自映射一遍。
    return createChannels(cipher, raw.map(toEntity));
  }

  /** 主密钥缺失 → null（不是错误：通知降级站内信是正常路径） */
  private cipherFromEnv(): CredentialCipher | null {
    const cfg = loadPlatformConfig(process.cwd());
    if (!cfg.masterKey) return null;
    try {
      return createCredentialCipher(cfg.masterKey);
    } catch {
      return null;
    }
  }
}
