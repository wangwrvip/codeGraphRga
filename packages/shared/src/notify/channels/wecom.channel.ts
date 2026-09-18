import type { ChannelTarget, NotifierChannel, RenderedMessage } from '../../notify';
import { ChannelSendError, debugRemoteText, safeRemoteCode } from './errors';

/** 最小 HTTP 客户端契约：唯一目的是把真实网络调用换成可注入替身，单测不打外网。 */
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

const WECOM_BASE = 'https://qyapi.weixin.qq.com/cgi-bin';
/** 提前 60s 视为过期，避免边界上拿到「立刻失效」的 token */
const TOKEN_SKEW_MS = 60_000;

export interface WecomConfig {
  corpid?: unknown;
  corpsecret?: unknown;
  agentid?: unknown;
}

interface CachedToken { token: string; expiresAt: number }

/** 进程内 access_token 缓存：key = corpid，多条配置各自成键。 */
const tokenCache = new Map<string, CachedToken>();

/** 测试用：清空 token 缓存，避免用例之间互相影响 */
export function __resetWecomTokenCache(): void {
  tokenCache.clear();
}

function str(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

/**
 * 企业微信自建应用渠道。两步流程：GET /gettoken 取 access_token（进程内缓存）→
 * POST /message/send 以 markdown 发给 touser。
 *
 * 错误消息只带 errcode/errmsg：corpsecret 出现在 gettoken 的 URL 里，任何把它写进异常的写法都会泄进日志。
 */
export class WecomChannel implements NotifierChannel {
  readonly kind = 'wecom' as const;
  private readonly corpid: string;
  private readonly corpsecret: string;
  private readonly agentid: string;

  constructor(cfg: WecomConfig, private readonly fetchImpl: FetchLike) {
    this.corpid = str(cfg.corpid);
    this.corpsecret = str(cfg.corpsecret);
    this.agentid = str(cfg.agentid);
  }

  verifyConfig(): string | null {
    if (!this.corpid) return '缺少 corpid';
    if (!this.corpsecret) return '缺少 corpsecret';
    if (!this.agentid) return '缺少 agentid';
    return null;
  }

  async send(target: ChannelTarget, msg: RenderedMessage): Promise<void> {
    const token = await this.accessToken();
    const res = await this.fetchImpl(`${WECOM_BASE}/message/send?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        touser: target.address,
        msgtype: 'markdown',
        agentid: this.agentid,
        markdown: { content: msg.markdown },
      }),
    });
    const body = (await res.json()) as { errcode?: number; errmsg?: string };
    if (body.errcode !== 0) {
      // errmsg 是远端可控文本（反代/网关完全可以把请求里的 corpsecret 回显回来）：
      // 只降级到 debug，异常只带 errcode。
      debugRemoteText('企业微信 errmsg', body.errmsg, [this.corpsecret]);
      throw new ChannelSendError('wecom', `企业微信发送失败：errcode=${safeRemoteCode(body.errcode)}`);
    }
  }

  /** 缓存命中直接用；取 token 失败一律抛错（不带 corpsecret，也不带回显的 errmsg） */
  private async accessToken(): Promise<string> {
    const cached = tokenCache.get(this.corpid);
    if (cached && cached.expiresAt > Date.now()) return cached.token;

    const res = await this.fetchImpl(
      `${WECOM_BASE}/gettoken?corpid=${encodeURIComponent(this.corpid)}&corpsecret=${encodeURIComponent(this.corpsecret)}`,
    );
    const body = (await res.json()) as { errcode?: number; errmsg?: string; access_token?: string; expires_in?: number };
    if (body.errcode !== 0 || !body.access_token) {
      debugRemoteText('企业微信 errmsg', body.errmsg, [this.corpsecret]);
      throw new ChannelSendError('wecom', `企业微信取 access_token 失败：errcode=${safeRemoteCode(body.errcode)}`);
    }
    const expiresAt = Date.now() + Number(body.expires_in ?? 0) * 1000 - TOKEN_SKEW_MS;
    tokenCache.set(this.corpid, { token: body.access_token, expiresAt });
    return body.access_token;
  }
}
