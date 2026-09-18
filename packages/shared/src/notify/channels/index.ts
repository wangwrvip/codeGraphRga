import type { ChannelKind } from '../../constants';
import type { NotifierChannel } from '../../notify';
import type { CredentialCipher } from '../../crypto/credential-crypto';
import { DingtalkChannel } from './dingtalk.channel';
import { EmailChannel } from './email.channel';
import { WecomChannel } from './wecom.channel';
import type { FetchLike } from './wecom.channel';

/**
 * 装配所需的渠道行（结构化，不依赖 @kb/db 实体类）。
 *
 * shared 是 api 与 worker 共同依赖的最底层包，**不得反向依赖 @kb/db**——
 * 那会引入 typeorm 实体与迁移的构建耦合。这里只声明装配真正读到的字段，
 * NotificationChannelEntity 形状天然满足，两边都能直接传。
 */
export interface ChannelRow {
  kind: string;
  configEnc: string;
  configIv: string;
  configTag: string;
  enabled: boolean;
}

export { WecomChannel, __resetWecomTokenCache } from './wecom.channel';
export { DingtalkChannel } from './dingtalk.channel';
export { EmailChannel } from './email.channel';
export { ChannelSendError, debugRemoteText, redactSecrets, safeRemoteCode, sanitizeRemoteText, REMOTE_TEXT_MAX } from './errors';
export { createNetSmtpSocket, expectCode, smtpErrorCode } from './smtp';
export type { SmtpSocket, SmtpSocketOptions, SmtpTranscript } from './smtp';
export type { FetchLike } from './wecom.channel';

/**
 * 渠道注册表：**新增渠道只需在这里加一项**（实现类 + 构造），
 * 通知编排层与 api 均不感知具体渠道——抽象形态即扩展点。
 * 键类型刻意收窄为 ChannelKind：将来扩 kind 时先改 shared 的 CHANNEL_KINDS。
 */
type ChannelBuilder = (cfg: Record<string, unknown>) => NotifierChannel;

const BUILDERS: Record<string, ChannelBuilder> = {
  wecom: (cfg) => new WecomChannel(cfg, (globalThis.fetch as unknown as FetchLike)),
  dingtalk: (cfg) => new DingtalkChannel(cfg, {}),
  email: (cfg) => new EmailChannel(cfg),
};

/**
 * kid → NotifierChannel。
 *
 * 装配纪律：**任何单个渠道的问题都不得抛给调用方**——未配主密钥（cipher 为 null）、
 * 密文被篡改/密钥不匹配导致解密失败、配置不合法（verifyConfig 非 null）、kind 未知，
 * 一律只是「该渠道不可用」（不进 Map），其余渠道照常装配。上层据此降级站内信。
 *
 * 另跳过 enabled=false 的行：正常路径下调用方只传「已启用」的行，这里再兜一层避免误投。
 */
export function createChannels(
  cipher: CredentialCipher | null,
  rows: ChannelRow[],
): Map<ChannelKind, NotifierChannel> {
  const map = new Map<ChannelKind, NotifierChannel>();
  if (!cipher) return map;

  for (const row of rows) {
    const kind = row.kind as ChannelKind;
    const builder = BUILDERS[kind];
    if (!builder) continue;                     // 未知 kind：扩展点尚未接线，跳过
    if (row.enabled === false) continue;

    let cfg: Record<string, unknown>;
    try {
      cfg = JSON.parse(cipher.decrypt({ enc: row.configEnc, iv: row.configIv, tag: row.configTag })) as Record<string, unknown>;
    } catch {
      continue;                                 // 解密失败 → 该渠道不可用（不泄露密文内容）
    }

    let channel: NotifierChannel;
    try {
      channel = builder(cfg);
    } catch {
      continue;                                 // 配置形状异常导致构造失败 → 同样只是不可用
    }
    if (channel.verifyConfig() !== null) continue;
    map.set(kind, channel);
  }
  return map;
}

/**
 * 轻校验一份明文配置：按 kind 装配临时实例后调 verifyConfig（不发网络请求、不抛错）。
 *
 * 与 createChannels **共用同一份 BUILDERS**——校验口径不会与装配漂移。
 * 用途：写配置时留「配错了但存进去了」的信号（`ChannelsService.upsert`）、
 * 管理端「测试发送」前的轻校验。
 */
export function verifyChannelConfig(kind: string, cfg: Record<string, unknown>): string | null {
  const builder = BUILDERS[kind];
  if (!builder) return `未注册的通知渠道：${kind}`;
  try {
    return builder(cfg).verifyConfig();
  } catch {
    return '配置形状异常';
  }
}
