import type { ChannelTarget, NotifierChannel, RenderedMessage } from '../../notify';
import { createNetSmtpSocket, expectCode, type SmtpSocket, type SmtpSocketOptions } from './smtp';

export interface EmailConfig {
  host?: unknown;
  port?: unknown;
  secure?: unknown;
  user?: unknown;
  pass?: unknown;
  from?: unknown;
}

export interface EmailChannelDeps {
  /** 会话替身工厂（测试注入脚本化 socket）；缺省用 node:net / node:tls 手写实现 */
  socketFactory?: (opts: SmtpSocketOptions) => SmtpSocket;
  /** 会话超时，默认 20s */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function str(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

/** RFC 2047 的 base64 编码词：中文主题必须编码，否则裸 UTF-8 头会被多数 MTA 拒绝或乱码 */
function encodeHeader(value: string): string {
  return `=?utf-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

/** base64 正文按 76 列折行（RFC 2045），避免超出 SMTP 行上限 */
function base64Body(text: string): string {
  return (Buffer.from(text, 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');
}

/**
 * 邮件渠道：手写最小 SMTP 会话（EHLO → AUTH LOGIN → MAIL FROM → RCPT TO → DATA → '.' → QUIT），
 * 不引入 nodemailer。任何阶段的应答不符预期即抛错——错误消息只带响应码与服务器应答，
 * **绝不包含密码**，也不会带上 base64 后的用户名/密码命令行。
 *
 * 凭据纪律：凭据纪律要点——AUTH LOGIN 的凭据作为独立命令行发送（不进错误消息），
 * 会话结束后连接立即关闭。
 */
export class EmailChannel implements NotifierChannel {
  readonly kind = 'email' as const;
  private readonly host: string;
  private readonly port: number;
  private readonly secure: boolean;
  private readonly user: string;
  private readonly pass: string;
  private readonly from: string;
  private readonly socketFactory: (opts: SmtpSocketOptions) => SmtpSocket;
  private readonly timeoutMs: number;

  constructor(cfg: EmailConfig, deps: EmailChannelDeps = {}) {
    this.host = str(cfg.host);
    this.port = Number(cfg.port);
    this.secure = cfg.secure === true || cfg.secure === 'true';
    this.user = str(cfg.user);
    this.pass = str(cfg.pass);
    this.from = str(cfg.from);
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.socketFactory = deps.socketFactory
      ?? ((opts) => createNetSmtpSocket({ ...opts, timeoutMs: this.timeoutMs }));
  }

  verifyConfig(): string | null {
    if (!this.host) return '缺少 host';
    if (!Number.isInteger(this.port) || this.port <= 0) return 'port 必须是大于 0 的整数';
    if (!this.user) return '缺少 user';
    if (!this.pass) return '缺少 pass';
    if (!this.from) return '缺少 from';
    return null;
  }

  async send(target: ChannelTarget, msg: RenderedMessage): Promise<void> {
    const sock = this.socketFactory({ host: this.host, port: this.port, secure: this.secure, timeoutMs: this.timeoutMs });
    try {
      await this.withTimeout(sock.connect(), 'SMTP 建连');
      expectCode((await this.withTimeout(sock.write('EHLO kb.local'), 'SMTP')).lines, '250');
      expectCode((await this.withTimeout(sock.write('AUTH LOGIN'), 'SMTP')).lines, '334');
      expectCode((await this.withTimeout(sock.write(Buffer.from(this.user, 'utf8').toString('base64')), 'SMTP')).lines, '334');
      expectCode((await this.withTimeout(sock.write(Buffer.from(this.pass, 'utf8').toString('base64')), 'SMTP')).lines, '235');
      expectCode((await this.withTimeout(sock.write(`MAIL FROM:<${this.from}>`), 'SMTP')).lines, '250');
      expectCode((await this.withTimeout(sock.write(`RCPT TO:<${target.address}>`), 'SMTP')).lines, '250');
      expectCode((await this.withTimeout(sock.write('DATA'), 'SMTP')).lines, '354');
      expectCode((await this.withTimeout(sock.write(this.buildMessage(target, msg)), 'SMTP')).lines, '250');
      await this.withTimeout(sock.write('QUIT'), 'SMTP');
    } finally {
      sock.close();
    }
  }

  /**
   * 会话级超时兜底：真实 socket 自带超时，但注入的替身（第三方实现同理）可能永远不 settle，
   * 这里再兜一层，保证「socket 不应答」一定以超时错误结束而不是挂起。
   */
  private withTimeout<T>(p: Promise<T>, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${label}超时（${this.timeoutMs}ms 内无应答）`)), this.timeoutMs);
      timer.unref?.();
      p.then(
        (v) => { clearTimeout(timer); resolve(v); },
        (e) => { clearTimeout(timer); reject(e); },
      );
    });
  }

  /** 报文：Subject 用 RFC2047 base64（中文），正文 text/plain + base64，以 CRLF.CRLF 收尾 */
  private buildMessage(target: ChannelTarget, msg: RenderedMessage): string {
    const body = [msg.markdown, msg.url && `查看详情：${msg.url}`].filter(Boolean).join('\n\n');
    return [
      `From: ${this.from}`,
      `To: ${target.address}`,
      `Subject: ${encodeHeader(msg.title)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      base64Body(body),
      '.',
      '',
    ].join('\r\n');
  }
}
