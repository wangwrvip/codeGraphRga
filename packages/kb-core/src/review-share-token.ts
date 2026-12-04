import { createHash, randomBytes } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { REVIEW_SHARE_TOKEN_PREFIX } from '@kb/shared';

/**
 * 评审结果邮件分享 token（review-share-token）。
 *
 * 安全语义与 PAT 同款：`kbr_` + 32 字节随机 base64url；库内只存 sha256；
 * 明文只在生成它的那一刻交给邮件载荷，任何 API/日志/审计不得回显。
 * 失败一律返回 null（查无/格式错不区分），不向调用方泄露评审存在性。
 *
 * 与 PAT 的差异：没有过期时间、没有 last_used 节流写——用户已确认「永久有效」，
 * 失效只靠重新生成覆盖 hash 或删除评审行。
 */

export interface ShareTokenGenerated { token: string; hash: string }

export function generateShareToken(): ShareTokenGenerated {
  const token = `${REVIEW_SHARE_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashShareToken(token) };
}

/** 令牌明文 → sha256 十六进制（64 位） */
export function hashShareToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * 按明文 token 查绑定的评审 id：命中返回 reviewId，否则 null。
 * 只查 `share_token_hash`，不 JOIN 其它表；评审被删除时自然查无行。
 */
export async function verifyShareToken(ds: DataSource, token: string): Promise<number | null> {
  if (typeof token !== 'string' || token === '') return null;
  const rows = (await ds.query(
    `SELECT id FROM reviews WHERE share_token_hash = $1`,
    [hashShareToken(token)],
  )) as Array<{ id: number | string }>;
  const row = rows[0];
  return row ? Number(row.id) : null;
}

/**
 * 为评审生成新 token 并落库，返回明文供邮件拼链接。
 * 每次调用都会覆盖旧 hash（终态唯一，正常只发生一次）。
 * raw UPDATE 的返回是 `[rows, rowCount]` 形态，按全局约束不判返回计数。
 */
export async function rotateShareToken(
  ds: DataSource,
  reviewId: number,
  now: () => Date = () => new Date(),
): Promise<string> {
  const gen = generateShareToken();
  await ds.query(
    `UPDATE reviews SET share_token_hash = $2, share_token_created_at = $3 WHERE id = $1`,
    [reviewId, gen.hash, now()],
  );
  return gen.token;
}
