/**
 * 通知中心「重发评审报告邮件」的载荷形状与旧通知解析（notification-resend-email）。
 *
 * 新兜底通知在写入时保存结构化载荷；功能上线前的兜底通知没有载荷，按固定正文格式解析。
 * 解析只接受「正文里仍带完整 token 链接」的通知：站内信正文会被截断到 1000 字，
 * 链接完好即说明整段正文没有被截断，按正文重发不会发出残缺邮件。
 */

/** 评审报告邮件失败兜底通知的标题前缀（worker `reportEmailFallback` 固定文案） */
export const REVIEW_REPORT_FALLBACK_TITLE_PREFIX = '评审报告邮件未发出：';

export interface NotificationResendEmailPayload {
  kind: 'email';
  address: string;
  title: string;
  body: string;
  url?: string;
}

/** 结构化载荷的运行时校验（DB jsonb 可能被手工改坏；不合格一律视为不可重发） */
export function isNotificationResendEmailPayload(value: unknown): value is NotificationResendEmailPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return (
    p.kind === 'email' &&
    typeof p.address === 'string' &&
    p.address.trim() !== '' &&
    typeof p.title === 'string' &&
    typeof p.body === 'string' &&
    (p.url === undefined || typeof p.url === 'string')
  );
}

/** 分享 token 链接的完整形态（`kbr_` + 43 位 base64url）；截断的 URL 必须拒绝 */
const SHARE_URL_RE = /^https?:\/\/\S+\/reviews\/\d+\?token=kbr_[A-Za-z0-9_-]{43}$/;

/**
 * 旧兜底通知正文 → 邮件载荷。正文由 worker 固定拼装：
 * `收件人 <address> 的评审报告邮件未能发出（<原因>），请人工转达。\n\n<报告>\n\n查看详情：<url>`
 *
 * 以下任一情况返回 null（= 不可重发）：标题不是兜底前缀、正文结构不匹配、地址为空、
 * 报告为空、链接缺失或被截断（URL 必须以完整的 43 位 token 结尾）。
 */
export function parseLegacyReviewReportFallback(title: string, body: string): NotificationResendEmailPayload | null {
  if (!title.startsWith(REVIEW_REPORT_FALLBACK_TITLE_PREFIX)) return null;
  const mailTitle = title.slice(REVIEW_REPORT_FALLBACK_TITLE_PREFIX.length);
  const m = /^收件人 (\S+) 的评审报告邮件未能发出（[^\n]*），请人工转达。\n\n([\s\S]+)\n\n查看详情：(\S+)$/.exec(body);
  if (!m) return null;
  const [, address, report, url] = m;
  if (!address || !report || !SHARE_URL_RE.test(url)) return null;
  return { kind: 'email', address, title: mailTitle, body: report, url };
}
