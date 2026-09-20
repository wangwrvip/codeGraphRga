import { createHash, randomBytes } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { MCP_PAT_LAST_USED_THROTTLE_SEC, MCP_PAT_PREFIX, MCP_PAT_PREFIX_LEN } from '@kb/shared';

/**
 * 个人访问令牌（PAT）核心（T5，§6.2 全部语义）：api 与 MCP 进程共用，本包无 Nest 依赖。
 * 安全红线：库里只存 sha256；明文只在生成时由调用方（POST 响应）唯一一次回显；
 * verifyPat 失败一律 null（查无/无效/已吊销不区分——不泄露存在性）。
 */

export interface PatGenerated { token: string; hash: string; prefix: string }

/** 生成 kbp_ + 43 位 base64url（32 bytes 随机）的令牌三元组；hash = sha256 hex（64 位）；prefix = 明文前 8 位 */
export function generatePat(): PatGenerated {
  const token = `${MCP_PAT_PREFIX}${randomBytes(32).toString('base64url')}`;
  return { token, hash: hashPat(token), prefix: token.slice(0, MCP_PAT_PREFIX_LEN) };
}

/** 令牌明文 → sha256 十六进制（64 位）。比对一律走哈希，任何路径不得回传明文。 */
export function hashPat(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export interface PatIdentity { patId: number; userId: number; username: string; role: string }

/**
 * 按明文令牌鉴定身份：JOIN users 取 username/role。
 * 失败一律返回 null——查无/无效/已吊销不区分，不泄露存在性。
 * last_used_at 节流写：距上次 ≥60s 才 UPDATE（raw UPDATE 返回 [rows, rowCount] 形态陷阱，
 * 全局约束：不判返回计数）；now 可注入便于测试。
 */
export async function verifyPat(ds: DataSource, token: string, now: () => Date = () => new Date()): Promise<PatIdentity | null> {
  const rows = await ds.query(
    `SELECT pat.id, pat.user_id, pat.revoked_at, pat.last_used_at, u.username, u.role
     FROM personal_access_tokens pat JOIN users u ON u.id = pat.user_id
     WHERE pat.token_hash = $1`,
    [hashPat(token)],
  );
  const row = rows[0] as
    | { id: number; user_id: number; username: string; role: string; revoked_at: Date | string | null; last_used_at: Date | string | null }
    | undefined;
  // 查无行 / 已吊销：同一答案 null，且都不发起任何写（写侧同样不得泄露存在性）
  if (!row || row.revoked_at !== null) return null;

  const lastUsedAt = row.last_used_at ? new Date(row.last_used_at) : null;
  const elapsedSec = lastUsedAt ? (now().getTime() - lastUsedAt.getTime()) / 1000 : Number.POSITIVE_INFINITY;
  if (!lastUsedAt || elapsedSec >= MCP_PAT_LAST_USED_THROTTLE_SEC) {
    // 节流写：只执行不判结果（计数判据不可靠，见函数注释）
    await ds.query(`UPDATE personal_access_tokens SET last_used_at = $1 WHERE id = $2`, [now(), row.id]);
  }
  return { patId: Number(row.id), userId: Number(row.user_id), username: row.username, role: row.role };
}

/** 落库一行令牌（只写 hash 与 prefix，绝不写明文），返回新行 id。 */
export async function createPatRow(ds: DataSource, userId: number, name: string, gen: PatGenerated): Promise<{ id: number }> {
  const rows = await ds.query(
    `INSERT INTO personal_access_tokens (user_id, name, token_hash, prefix) VALUES ($1, $2, $3, $4) RETURNING id`,
    [userId, name, gen.hash, gen.prefix],
  );
  return { id: Number(rows[0].id) };
}

export interface PatRowView { id: number; name: string; prefix: string; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }

/** 本人令牌列表（含已吊销行，吊销与否由 revokedAt 表达）。只回安全字段——绝无 token_hash/明文。 */
export async function listPatRows(ds: DataSource, userId: number): Promise<PatRowView[]> {
  const rows = await ds.query(
    `SELECT id, name, prefix, last_used_at, revoked_at, created_at
     FROM personal_access_tokens WHERE user_id = $1 ORDER BY id`,
    [userId],
  );
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    prefix: String(r.prefix),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at as Date).toISOString() : null,
    revokedAt: r.revoked_at ? new Date(r.revoked_at as Date).toISOString() : null,
    createdAt: new Date(r.created_at as Date).toISOString(),
  }));
}

/**
 * 吊销本人未吊销的令牌 → true；否则 false（控制器转 404）。
 * 先 SELECT 后 UPDATE：raw UPDATE 的返回是 [rows, rowCount] 形态，计数判据不可靠（全局约束）——
 * 「本人且未吊销」的判定完全放在 SELECT，UPDATE 只执行、不判返回计数。
 */
export async function revokePatRow(ds: DataSource, userId: number, id: number): Promise<boolean> {
  const rows = await ds.query(
    `SELECT id FROM personal_access_tokens WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [id, userId],
  );
  if (!rows[0]) return false;
  await ds.query(`UPDATE personal_access_tokens SET revoked_at = now() WHERE id = $1`, [id]);
  return true;
}
