import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import {
  CHANNEL_KINDS,
  createCredentialCipher,
  loadPlatformConfig,
  maskChannelConfig,
  verifyChannelConfig,
  type ChannelConfigView,
  type ChannelKind,
  type CredentialCipher,
} from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

/**
 * 渠道配置的写读面（管理端）。
 *
 * 安全纪律（本文件是凭据流转的唯一入口）：
 * - 明文 config 只在 upsert 的调用栈内存在，落库即 AES-256-GCM 密文（api 加密 / worker 解密）；
 * - 任何返回值都走 ChannelConfigView —— **只**含 kind/enabled/maskedHint/configured，
 *   绝不回 config_enc/iv/tag 或明文；
 * - 错误消息只提字段名，不回显字段值。
 */
@Injectable()
export class ChannelsService {
  private readonly logger = new Logger(ChannelsService.name);

  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /** 三种 kind 恒返回（未配置的 configured:false、maskedHint:''），前端无需自己补空位 */
  async list(projectId: number): Promise<ChannelConfigView[]> {
    await this.assertProject(projectId);
    const rows = (await this.ds.query(
      // 只取展示所需列：密文列根本不进内存，从源头杜绝误回传
      `SELECT kind, enabled, masked_hint FROM notification_channels WHERE project_id=$1`,
      [projectId],
    )) as Array<{ kind: ChannelKind; enabled: boolean; masked_hint: string }>;
    const byKind = new Map(rows.map((r) => [r.kind, r]));
    return CHANNEL_KINDS.map((kind) => this.toView(kind, byKind.get(kind)));
  }

  /** enabled 省略时保持原值（新行为 true）；UPSERT 命中唯一约束 (project_id, kind) */
  async upsert(
    projectId: number,
    kind: ChannelKind,
    config: Record<string, unknown>,
    enabled?: boolean,
  ): Promise<ChannelConfigView> {
    await this.assertProject(projectId);
    this.assertKind(kind);
    const normalized = this.normalize(kind, config);
    // 写时**不拦截**不合法配置（契约：不可用判定在「测试发送」与 worker 装配时），但要留信号：
    // 落库后 list 视图对好配置与坏配置一律 configured:true，管理员否则分不清「配好了」与
    // 「配错了但存进去了」。日志**只带 kind**，不带任何配置值/凭据。
    if (verifyChannelConfig(kind, normalized) !== null) {
      this.logger.warn(`通知渠道配置未通过轻校验（已保存但不可用）：kind=${kind}`);
    }
    const triple = this.cipherOrThrow().encrypt(JSON.stringify(normalized));
    const maskedHint = maskChannelConfig(kind, normalized);

    const rows = await this.ds.query(
      `INSERT INTO notification_channels (project_id, kind, config_enc, config_iv, config_tag, masked_hint, enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (project_id, kind) DO UPDATE SET
         config_enc = EXCLUDED.config_enc,
         config_iv = EXCLUDED.config_iv,
         config_tag = EXCLUDED.config_tag,
         masked_hint = EXCLUDED.masked_hint,
         enabled = COALESCE($8, notification_channels.enabled),
         updated_at = now()
       RETURNING kind, enabled, masked_hint`,
      [projectId, kind, triple.enc, triple.iv, triple.tag, maskedHint, enabled ?? true, enabled ?? null],
    );
    return this.toView(kind, rows[0]);
  }

  async remove(projectId: number, kind: ChannelKind): Promise<void> {
    await this.assertProject(projectId);
    this.assertKind(kind);
    // 幂等：删不存在的行也返回成功（204），前端无需先查再删
    await this.ds.query(`DELETE FROM notification_channels WHERE project_id=$1 AND kind=$2`, [projectId, kind]);
  }

  /** 「测试发送」用：取明文字段做轻校验 + 真发。projectId 不存在 → 404 */
  async getPlainConfig(projectId: number, kind: ChannelKind): Promise<Record<string, unknown> | null> {
    await this.assertProject(projectId);
    this.assertKind(kind);
    const rows = await this.ds.query(
      `SELECT config_enc, config_iv, config_tag, enabled FROM notification_channels WHERE project_id=$1 AND kind=$2`,
      [projectId, kind],
    );
    const row = rows[0];
    if (!row) return null;
    return JSON.parse(
      this.cipherOrThrow().decrypt({ enc: row.config_enc, iv: row.config_iv, tag: row.config_tag }),
    ) as Record<string, unknown>;
  }

  /** 明文形状归一：agentid 允许 string/number，落库前统一转 string（其余字段原样交给 verifyConfig 判空） */
  private normalize(kind: ChannelKind, config: Record<string, unknown>): Record<string, unknown> {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new BadRequestException('config 必须是对象');
    }
    if (kind === 'wecom' && config.agentid !== undefined && config.agentid !== null) {
      return { ...config, agentid: String(config.agentid) };
    }
    return { ...config };
  }

  private toView(kind: ChannelKind, row?: { kind: string; enabled: boolean; masked_hint: string }): ChannelConfigView {
    if (!row) return { kind, enabled: false, maskedHint: '', configured: false };
    return { kind, enabled: row.enabled, maskedHint: row.masked_hint, configured: true };
  }

  private assertKind(kind: string): void {
    if (!(CHANNEL_KINDS as readonly string[]).includes(kind)) {
      throw new BadRequestException(`未知的通知渠道：${kind}`);
    }
  }

  private async assertProject(projectId: number): Promise<void> {
    const rows = await this.ds.query(`SELECT id FROM projects WHERE id=$1`, [projectId]);
    if (!rows[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
  }

  /** 照抄 ProjectsService.cipherOrThrow 的中文提示（未配主密钥不可写凭据） */
  private cipherOrThrow(): CredentialCipher {
    const cfg = loadPlatformConfig(process.cwd());
    if (!cfg.masterKey) {
      throw new BadRequestException(
        '未配置 KB_MASTER_KEY，无法保存凭据。生成：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"',
      );
    }
    return createCredentialCipher(cfg.masterKey);
  }
}
