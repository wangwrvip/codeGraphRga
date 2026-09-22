import type { DataSource } from 'typeorm';
import { parseUnifiedDiff, toProjectRelativePath, type DiffFile, type PlatformConfig } from '@kb/shared';
import type { SvnClient } from '@kb/svn-client';
import { decryptProjectAuth } from './auth-decrypt';
import type { ProjectRow } from './project';

/** commits 列表过滤/分页参数（api 的 CommitFilter 同型；本包不依赖 api 类型面）。
 *  path = 单文件历史：按项目相对路径反查 changed_files（见 queryCommitsPage 内注释）。 */
export interface CommitFilterCore { author?: string; from?: string; to?: string; q?: string; path?: string; page: number; pageSize: number }

/** commits 行投影：commitDate 已转 ISO 字符串（api 响应字段名为 date）。 */
export interface CommitRowCore { revision: number; author: string; commitDate: string; message: string; changedCount: number }

/** svn 不可达（中性 Error）：api 映射 503，MCP 工具转错误文本不崩进程。
 *  消息为固定中文短语，不携带内层错误——杜绝 svn stderr 里的凭据明文外泄。 */
export class SvnUnreachableError extends Error {}

/** commits 缓存表为事实源（全参数化 WHERE）——SQL 自 history.service.ts 逐字搬移，零行为变更。 */
export async function queryCommitsPage(
  ds: DataSource,
  projectId: number,
  f: CommitFilterCore,
): Promise<{ total: number; items: CommitRowCore[] }> {
  const where = ['project_id = $1'];
  const params: unknown[] = [projectId];
  if (f.author) { params.push(f.author); where.push(`author = $${params.length}`); }
  if (f.from) { params.push(`${f.from} 00:00:00`); where.push(`commit_date >= $${params.length}::timestamptz`); }
  if (f.to) { params.push(`${f.to} 23:59:59`); where.push(`commit_date <= $${params.length}::timestamptz`); }
  if (f.q) { params.push(`%${f.q}%`); where.push(`message ILIKE $${params.length}`); }
  if (f.path) {
    // 单文件历史：changed_files 是仓库根锚定路径（如 /trunk/.../nvram_redis/a.c，带前导斜杠），
    // 与 browse/history 用的项目相对路径恰为后缀关系（toProjectRelativePath 的逆向）。
    // 用 right() 后缀相等而不是 LIKE：路径里的 %/_ 不会变成通配符；'/'+p 前置斜杠避免
    // a/x.c 误匹配 ba/x.c；`e = $p` 覆盖 svn_url 即项目目录时 changed_files 已是项目相对的形态。
    params.push(f.path);
    const p = params.length;
    where.push(
      `EXISTS (SELECT 1 FROM jsonb_array_elements_text(changed_files) e WHERE e = $${p} OR right(e, length($${p}) + 1) = '/' || $${p})`,
    );
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  const total = (await ds.query(`SELECT count(*)::int AS n FROM commits ${whereSql}`, params))[0].n;
  const offset = (f.page - 1) * f.pageSize;
  const rows = await ds.query(
    `SELECT revision, author, commit_date, message, jsonb_array_length(changed_files) AS changed_count
     FROM commits ${whereSql} ORDER BY revision DESC OFFSET $${params.length + 1} LIMIT $${params.length + 2}`,
    [...params, offset, f.pageSize],
  );
  const items: CommitRowCore[] = rows.map((r: Record<string, unknown>) => ({
    revision: r.revision as number,
    author: r.author as string,
    commitDate: new Date(r.commit_date as string).toISOString(),
    message: r.message as string,
    changedCount: r.changed_count as number,
  }));
  return { total, items };
}

/** 缓存表当前最大版本（QA 缓存键的 maxRev，§5.5）；空表 → null。 */
export async function queryMaxRevision(ds: DataSource, projectId: number): Promise<number | null> {
  const maxRow = await ds.query(`SELECT max(revision) AS m FROM commits WHERE project_id = $1`, [projectId]);
  return maxRow[0]?.m ?? null;
}

/** 最近一次 svn 同步成功时间（列表 asOf）；无 → null。 */
export async function queryAsOf(ds: DataSource, projectId: number): Promise<string | null> {
  const asOfRow = await ds.query(
    `SELECT max(created_at) AS t FROM sync_events WHERE project_id = $1 AND kind = 'svn' AND status = 'ok'`,
    [projectId],
  );
  return asOfRow[0]?.t ? new Date(asOfRow[0].t as string).toISOString() : null;
}

/** svn diff + 解析 + repoRoot 剥离。
 *  剥离唯一化（§3，计划明文批准的唯一语义统一点）：原 api 内联剥前缀改为统一调
 *  @kb/shared 的 toProjectRelativePath（仓库根 = svn_url 去掉最后一段、再剥项目段）。
 *  svn / 凭据失败一律 SvnUnreachableError（api 侧映射 503 { reason: 'svn 不可达' }）。 */
export async function svnDiffParsed(
  deps: { svn: Pick<SvnClient, 'diff'>; cfg: PlatformConfig },
  row: ProjectRow,
  from: number,
  to: number,
): Promise<DiffFile[]> {
  try {
    const auth = decryptProjectAuth(deps.cfg, row);
    const stdout = await deps.svn.diff(row.svn_url, from, to, auth);
    const files = parseUnifiedDiff(stdout);
    for (const f of files) f.path = toProjectRelativePath(row.svn_url, f.path);
    return files;
  } catch {
    throw new SvnUnreachableError('svn 不可达');
  }
}
