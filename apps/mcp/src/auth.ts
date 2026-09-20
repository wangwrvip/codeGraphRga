import type { DataSource } from 'typeorm';
import { verifyPat, type PatIdentity } from '@kb/kb-core';

/**
 * MCP 进程的 PAT 鉴权（T11）：本文件是 verifyPat（T5，@kb/kb-core）到 HTTP 头之间的薄包装。
 * 安全红线：userId 只来自这里鉴定出的 PatIdentity，绝不取请求体；
 * 任何失败一律 null，上层只回同一个 401 {"error":"invalid_token"}，不区分原因、不泄露存在性。
 */

/** 'Bearer kbp_xxx' → 'kbp_xxx'；无/非 Bearer → null（scheme 大小写敏感，按 RFC 6750） */
export function extractBearer(header: string | undefined): string | null {
  if (header === undefined) return null;
  const m = /^Bearer (\S+)$/.exec(header);
  return m ? m[1] : null;
}

/**
 * verifyPat 包装：任何失败（无 Bearer / 查无 / 已吊销 / 底层异常）→ null。
 * 查无与已吊销返回同一答案由 verifyPat 保证；这里额外兜住底层异常（如连接失败），
 * 保证「鉴权失败」永远是同一个 401，而不是 500——鉴权路径不泄露令牌状态。
 */
export async function authenticate(ds: DataSource, header: string | undefined): Promise<PatIdentity | null> {
  const token = extractBearer(header);
  if (!token) return null;
  try {
    return await verifyPat(ds, token);
  } catch {
    return null;
  }
}
