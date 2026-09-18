import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { ChannelSendError, debugRemoteText } from './errors';

/** 会话转录：记录客户端发出的每一行与建连次数（测试断言握手序列用）。 */
export interface SmtpTranscript {
  writes: string[];
  connectCalls: boolean[];
}

/**
 * 一条 SMTP 会话的最小抽象。write 发一行（不含结尾 CRLF，实现自行追加）并返回服务器的应答行；
 * connect 建连并返回服务器 banner。应答行按 SMTP 多行语法给出（'250-a' 续行 / '250 b' 结束行）。
 */
export interface SmtpSocket {
  /** 建连并返回服务器 banner（220 行）；超时一并在此抛出 */
  connect(): Promise<{ lines: string[] }>;
  write(line: string): Promise<{ lines: string[]; silence?: boolean }>;
  close(): void;
}

export interface SmtpSocketOptions {
  host: string;
  port: number;
  secure: boolean;
  /** 命令级超时（毫秒）：服务器不应答时以超时错误结束，不得挂起 */
  timeoutMs: number;
}

/**
 * 真实 TCP/TLS 会话。应答按「遇到不以 '-' 结尾的码行即结束」聚合——这是 SMTP 的多行应答约定，
 * 普通单行应答天然满足。banner 与每个命令的应答共用同一个 pending 收口，故 connect 与 write
 * 都不可能出现「应答先到、Promise 后建」的丢包。
 */
export function createNetSmtpSocket(opts: SmtpSocketOptions, transcript?: SmtpTranscript): SmtpSocket {
  let socket: Socket | null = null;
  let buffer = '';
  let pending: {
    resolve: (v: { lines: string[] }) => void;
    reject: (e: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;

  const settle = (fn: (p: NonNullable<typeof pending>) => void): void => {
    if (!pending) return;
    const p = pending;
    pending = null;
    clearTimeout(p.timer);
    fn(p);
  };

  const feed = (chunk: string): void => {
    buffer += chunk;
    const lines = buffer.split('\r\n');
    buffer = lines.pop() ?? '';
    if (!lines.length) return;
    // 多行应答：最后一行形如 '250 xxx'（第 4 个字符不是 '-'）
    if (!lines.some((l) => /^\d{3}[^-]/.test(l))) return;
    const captured = lines;
    settle((p) => p.resolve({ lines: captured }));
  };

  const onError = (e: Error): void => {
    // 连接级异常（TLS/DNS/网络）的原文可能带上远端可控字符串：只降级到 debug，异常只带固定文案
    settle((p) => {
      socket?.destroy();
      debugRemoteText('SMTP 连接异常', e.message);
      p.reject(new ChannelSendError('email', 'SMTP 连接异常'));
    });
  };

  const awaitWithTimeout = (timeoutMs: number, label: string): Promise<{ lines: string[] }> => {
    if (!socket) return Promise.reject(new ChannelSendError('email', 'SMTP 会话未建立'));
    return new Promise<{ lines: string[] }>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket?.destroy();
        settle((p) => p.reject(new ChannelSendError('email', `${label}超时（${timeoutMs}ms 内无应答）`)));
      }, timeoutMs);
      timer.unref?.();
      pending = { resolve, reject, timer };
    });
  };

  return {
    async connect(): Promise<{ lines: string[] }> {
      transcript?.connectCalls.push(true);
      socket = opts.secure
        ? tlsConnect({ host: opts.host, port: opts.port, rejectUnauthorized: true })
        : netConnect({ host: opts.host, port: opts.port });
      socket.setEncoding('utf8');
      socket.on('data', feed);
      socket.once('error', onError);
      // 先建 pending 再等 'connect'：banner 可能与建连同 tick 到达
      const banner = await awaitWithTimeout(opts.timeoutMs, 'SMTP 建连');
      return banner;
    },
    async write(line: string): Promise<{ lines: string[] }> {
      if (!socket) throw new ChannelSendError('email', 'SMTP 会话未建立');
      transcript?.writes.push(line);
      socket.write(`${line}\r\n`);
      return awaitWithTimeout(opts.timeoutMs, 'SMTP');
    },
    close(): void {
      socket?.end();
      socket?.destroy();
      socket = null;
    },
  };
}

/** 应答里是否出现 4xx/5xx 行（用于给出「响应码」错误；不含任何凭据） */
export function smtpErrorCode(lines: string[]): string {
  const bad = lines.find((l) => /^[45]\d\d/.test(l));
  return bad ? bad.slice(0, 3) : '未知';
}

/**
 * 期望应答码前缀不符即抛错。错误消息**只带响应码**：
 * - 不含客户端命令行——AUTH LOGIN 的 base64 凭据因此不进异常；
 * - 也不含服务器应答原文——服务器可以把客户端命令行原样回显（恶意/异常 SMTP），
 *   那段文本是远端可控的，进异常即随 API 响应与管理端原因外逃（T8 修复轮 I-5）。
 * 远端原文降级到 debug 日志（已消毒 + 抹除 secrets 传入的凭据）。
 */
export function expectCode(lines: string[], prefix: string, secrets: readonly string[] = []): void {
  if (lines.some((l) => l.startsWith(prefix))) return;
  debugRemoteText('SMTP 应答异常', lines.join(' / '), secrets);
  throw new ChannelSendError('email', `SMTP 应答异常：期望 ${prefix}xxx，响应码 ${smtpErrorCode(lines)}`);
}
