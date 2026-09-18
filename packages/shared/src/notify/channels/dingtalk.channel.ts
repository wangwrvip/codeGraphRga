import { createHmac } from 'node:crypto';
import type { ChannelTarget, NotifierChannel, RenderedMessage } from '../../notify';
import { ChannelSendError, debugRemoteText, safeRemoteCode } from './errors';
import type { FetchLike } from './wecom.channel';

export interface DingtalkConfig {
  webhook?: unknown;
  secret?: unknown;
}

export interface DingtalkDeps {
  /** 真实网络调用替身；生产传全局 fetch */
  fetchImpl?: FetchLike;
  /** 注入当前时间（加签用），便于测试复算 sign */
  now?: () => number;
}

function str(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

/**
 * 钉钉群机器人渠道。有 secret 时按官方口径加签：
 *   timestamp = 毫秒时间戳；sign = base64(hmacSHA256(secret, `${timestamp}\n${secret}`))
 * 加签用 node crypto 手写（不引 SDK）；追加 query 时按 URL 是否已有 '?' 选择分隔符。
 *
 * URL 里带 access_token 与 sign，错误消息只带 errcode/errmsg，不得回显 URL。
 */
export class DingtalkChannel implements NotifierChannel {
  readonly kind = 'dingtalk' as const;
  private readonly webhook: string;
  private readonly secret: string;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;

  constructor(cfg: DingtalkConfig, fetchImplOrDeps: FetchLike | DingtalkDeps) {
    this.webhook = str(cfg.webhook);
    this.secret = str(cfg.secret);
    const deps: DingtalkDeps = typeof fetchImplOrDeps === 'function'
      ? { fetchImpl: fetchImplOrDeps }
      : fetchImplOrDeps;
    this.fetchImpl = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.now = deps.now ?? Date.now;
  }

  verifyConfig(): string | null {
    if (!this.webhook) return '缺少 webhook';
    if (!/^https?:\/\//.test(this.webhook)) return 'webhook 必须是 http(s) 地址';
    return null;
  }

  async send(target: ChannelTarget, msg: RenderedMessage): Promise<void> {
    const res = await this.fetchImpl(this.signedUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        msgtype: 'markdown',
        markdown: { title: msg.title, text: [msg.markdown, msg.url && `[查看详情](${msg.url})`].filter(Boolean).join('\n\n') },
      }),
    });
    const body = (await res.json()) as { errcode?: number; errmsg?: string };
    if (body.errcode !== 0) {
      // errmsg 是远端可控文本：只降级到 debug（并抹掉 secret 及其 base64），异常只带 errcode
      debugRemoteText('钉钉 errmsg', body.errmsg, [this.secret]);
      throw new ChannelSendError('dingtalk', `钉钉发送失败：errcode=${safeRemoteCode(body.errcode)}`);
    }
  }

  /** 无 secret → 原样；有 secret → 追加 &timestamp=&sign=（URL 已有 '?' 用 &，否则用 ?） */
  private signedUrl(): string {
    if (!this.secret) return this.webhook;
    const timestamp = this.now();
    const sign = createHmac('sha256', this.secret).update(`${timestamp}\n${this.secret}`).digest('base64');
    const sep = this.webhook.includes('?') ? '&' : '?';
    return `${this.webhook}${sep}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`;
  }
}
