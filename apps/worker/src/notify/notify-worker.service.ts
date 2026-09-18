import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '@kb/db';
import {
  createChannels,
  createCredentialCipher,
  loadPlatformConfig,
  type ChannelKind,
  type ChannelRow,
  type CredentialCipher,
  type NotifierChannel,
} from '@kb/shared';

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
 */
@Injectable()
export class NotifyWorkerService {
  private readonly logger = new Logger(NotifyWorkerService.name);
  private readonly deps: NotifyWorkerDeps;

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource, deps: NotifyWorkerDeps = {}) {
    this.deps = deps;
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
