import type { DataSource } from 'typeorm';
import type { UserRole } from '@kb/shared';

/**
 * 项目可见性判定核心（design §3.2，group-project-access）。
 * api（守卫/断言/列表过滤）与 mcp（三工具）共用；本包无 Nest 依赖。
 * api 的 SessionUser 与 MCP 经 PAT 鉴定的身份结构上均满足 Viewer。
 */
export interface Viewer {
  id: number;
  role: UserRole;
}

/**
 * 项目对请求者可见 ⇔ admin 或名单命中。
 * admin 短路在前（不查库）；user 查 EXISTS。判定走查库、不缓存——名单变更即时生效。
 */
export async function canAccess(ds: DataSource, viewer: Viewer, projectId: number): Promise<boolean> {
  if (viewer.role === 'admin') return true;
  const rows = await ds.query(
    `SELECT 1 AS ok FROM project_user_access WHERE project_id=$1 AND user_id=$2 LIMIT 1`,
    [projectId, viewer.id],
  );
  return rows.length > 0;
}

/**
 * user 的可见项目 id 集（升序）。admin 返回 null 哨兵 = 全量（调用方免 JOIN/免过滤）。
 * user 无任何命中 → 空数组（调用方须直接给空结果，不再查库）。
 */
export async function visibleProjectIds(ds: DataSource, viewer: Viewer): Promise<number[] | null> {
  if (viewer.role === 'admin') return null;
  const rows = await ds.query(
    `SELECT project_id FROM project_user_access WHERE user_id=$1 ORDER BY project_id`,
    [viewer.id],
  );
  return (rows as Array<{ project_id: number | string }>).map((r) => Number(r.project_id));
}
