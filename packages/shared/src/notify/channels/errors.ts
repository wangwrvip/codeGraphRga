import type { ChannelKind } from '../../constants';

/**
 * 渠道错误与远端文本的安全出口（T8 修复轮 I-5）。
 *
 * 威胁模型：渠道的失败信息里混着**远端可控文本**——SMTP 服务器应答行、企微/钉钉的 errmsg。
 * 一个回显 AUTH 行的异常/恶意 SMTP 服务器会把 `AUTH LOGIN <base64 密码>` 原样送回来；
 * 谁把它写进异常 message，谁就把它送进了 API 响应与管理端看到的失败原因（日志同理）。
 *
 * 三条纪律：
 * 1. 抛出的错误只带**固定中文文案 + 响应码/errcode**，不嵌远端文本（见 ChannelSendError）；
 * 2. 远端文本只在 console.debug 出现（生产日志级别通常不落 debug），且必须先消毒；
 * 3. 已知凭据（原文与其 base64 形式）在 debug 文本里抹成 `***`——覆盖「服务器回显客户端命令行」这一类。
 *
 * 为什么用 console 而不是 Nest Logger：shared 是 api 与 worker 共同依赖的最底层包，
 * **不依赖 @nestjs/common**（包内已有 console.warn 的先例，见 crypto/master-key-bootstrap.ts）。
 */

/** 远端文本进入日志的长度上限（字符） */
export const REMOTE_TEXT_MAX = 200;

/** 控制字符（C0 / DEL / C1）：CR/LF 可以用来伪造日志行，一律换成空格 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]+/g;

/** 远端可控文本的消毒：剥离控制字符、压缩空白、截断到 max */
export function sanitizeRemoteText(value: unknown, max: number = REMOTE_TEXT_MAX): string {
  const s = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
  return s.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 已知凭据的两种形态（原文 + base64）在文本里抹成 ***（不改变其余内容） */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    for (const form of new Set([secret, Buffer.from(secret, 'utf8').toString('base64')])) {
      out = out.split(form).join('***');
    }
  }
  return out;
}

/**
 * 远端文本降级到 debug 日志：先抹已知凭据，再消毒。
 * 仅作排障——**绝不进异常 message、绝不进 API 响应，也绝不进 warn/error 日志**。
 */
export function debugRemoteText(label: string, remote: unknown, secrets: readonly string[] = []): void {
  const raw = typeof remote === 'string' ? remote : remote === null || remote === undefined ? '' : String(remote);
  const safe = sanitizeRemoteText(redactSecrets(raw, secrets));
  if (!safe) return;
  console.debug(`[notify] ${label}（远端文本已消毒并抹除凭据，仅供排障）：${safe}`);
}

/**
 * 响应码的安全渲染：errcode 同样来自远端，恶意/异常服务端可把任意文本（甚至凭据）塞进去，
 * 故只接受数字或纯数字字符串，其余一律渲染成「未知」。
 */
export function safeRemoteCode(value: unknown): string {
  if (typeof value === 'string' && value.trim() === '') return '未知';
  if (typeof value !== 'number' && typeof value !== 'string') return '未知';
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : '未知';
}

/**
 * 渠道失败。**message 只含固定中文文案 + 响应码/errcode**：远端文本一律不进异常。
 *
 * `ChannelTestRunner` 只把本类型错误的 message 透给管理端，其余异常一律折叠成通用文案——
 * 于是「第三方/将来新增的渠道实现」也无法把远端文本送上 API。
 */
export class ChannelSendError extends Error {
  readonly kind: ChannelKind;

  constructor(kind: ChannelKind, message: string) {
    super(message);
    this.name = 'ChannelSendError';
    this.kind = kind;
  }
}
