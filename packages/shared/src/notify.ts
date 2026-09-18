import type { ChannelKind, NotifyLevel } from './constants';

/** 渲染完成的单条通知（渠道无关）。markdown 为渠道正文；url 为可选的「查看详情」跳转。 */
export interface RenderedMessage {
  title: string;
  markdown: string;
  url?: string;
  level: NotifyLevel;
}

/** 投递目标：渠道无关的「收件人标识」（企微 userid / 钉钉手机号 / 邮箱地址）。
 *  刻意只留 address 一个字段：将来加 webhook / 微信适配器时，实现自己解释这个字符串，核心不动。 */
export interface ChannelTarget {
  address: string;
}

/** 渠道对管理端的展示视图：**只**回掩码与是否配置，绝不含 config_enc/iv/tag 或明文。 */
export interface ChannelConfigView {
  kind: ChannelKind;
  enabled: boolean;
  maskedHint: string;
  configured: boolean;
}

/**
 * 通知渠道契约。新增渠道 = 新增一个实现 + 在 worker 的注册表里加一项（外加 CHANNEL_KINDS 与
 * 本文件的掩码/校验表），api 与通知编排层不需要改动。
 */
export interface NotifierChannel {
  readonly kind: ChannelKind;
  /** 轻校验配置（管理端「测试发送」与 worker 装配时调用）；返回 null 表示合法，否则返回中文错误原因 */
  verifyConfig(): string | null;
  /** 投递一条消息。失败必须抛错——上层据此记审计并降级站内信，不得静默吞掉。 */
  send(target: ChannelTarget, msg: RenderedMessage): Promise<void>;
}

/** 留前 n 位后打码；空值返回空串（字段本就没配，展示为空比 '***' 更准确），非空短值整体打码 */
function head(value: unknown, n: number): string {
  const s = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  if (!s) return '';
  return n > 0 && s.length > n ? `${s.slice(0, n)}***` : '***';
}

/** 从 webhook URL 里抽 access_token：只露前后各 3 位；取不到 token 时整体打码 */
function maskWebhook(webhook: unknown): string {
  const url = typeof webhook === 'string' ? webhook : '';
  if (!url) return '';
  const token = /[?&]access_token=([^&\s]+)/.exec(url)?.[1] ?? '';
  const shown = token.length > 6 ? `${token.slice(0, 3)}***${token.slice(-3)}` : '***';
  return `...access_token=${shown}`;
}

/**
 * 明文配置 JSON → 展示用掩码（如 'corpid=ww1***, agentid=100***'）。
 * 不变式：**输出绝不包含任何 secret 字段的值**（corpsecret / dingtalk secret / smtp pass），
 * 且不会留下可直接使用的完整 access_token。字段缺失或类型异常时降级为打码而非抛错。
 */
export function maskChannelConfig(kind: ChannelKind, cfg: Record<string, unknown>): string {
  switch (kind) {
    case 'wecom':
      return `corpid=${head(cfg.corpid, 3)}, agentid=${head(cfg.agentid, 3)}`;
    case 'dingtalk':
      return `webhook=${maskWebhook(cfg.webhook)}`;
    case 'email':
      return `user=${head(cfg.user, 1)}, host=${typeof cfg.host === 'string' ? cfg.host : ''}:${typeof cfg.port === 'number' ? cfg.port : ''}`;
    default:
      // 未知 kind（新增渠道尚未补掩码实现）→ 一律整体打码，宁可不展示也不泄露
      return '***';
  }
}
