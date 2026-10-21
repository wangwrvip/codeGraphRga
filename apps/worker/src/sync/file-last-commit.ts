import type { DataSource } from 'typeorm';
import { toProjectRelativePath } from '@kb/shared';

export interface ProjectPathContext {
  svnUrl: string;
  repositoryRoot?: string;
}

function parseUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/** URL pathname 的解码后段；**解码失败返回 null**（「无法判定」，与合法的空数组 `[]` 区分：
 *  `[]` 是「仓库根=主机根」的合法形态，混同会让前缀判定恒真、把项目内路径误判为项目外而静默丢弃）。 */
function urlPathSegments(u: URL): string[] | null {
  try {
    return decodeURIComponent(u.pathname).replace(/\/+$/, '').split('/').filter(Boolean);
  } catch {
    return null;   // 百分号编码损坏：无法判定 → 走回退分支
  }
}

/** 反斜杠→/、折叠连续 /、去掉首尾 /（不剥内部层级） */
function normalize(raw: string): string {
  return raw.replaceAll('\\', '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
}

/** 丢弃空路径、`.`、`..` 与空 segment；返回项目相对规范形 */
function clean(raw: string): string | null {
  const rel = normalize(raw);
  if (!rel) return null;
  const segs = rel.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return null;
  return rel;
}

/**
 * svn log -v 的仓库根锚定路径 → 项目相对路径。
 * 能用 Repository Root 精确判定项目边界时，项目外路径返回 null；
 * 无法判定时回退 toProjectRelativePath 的既有语义（不丢弃）。
 */
export function resolveProjectPath(ctx: ProjectPathContext, raw: string): string | null {
  const rel = clean(raw);
  if (!rel) return null;

  const url = parseUrl(ctx.svnUrl);
  const root = parseUrl(ctx.repositoryRoot);
  if (url && root) {
    const urlSegs = urlPathSegments(url);
    const rootSegs = urlPathSegments(root);
    // 任一侧解码损坏（null）→ 跳过精确判定，落到下面的 toProjectRelativePath 回退分支
    if (urlSegs !== null && rootSegs !== null) {
      const hasPrefix = urlSegs.length >= rootSegs.length
        && rootSegs.every((seg, i) => urlSegs[i] === seg);
      if (hasPrefix) {
        const projectRepoPath = urlSegs.slice(rootSegs.length).join('/');
        if (!projectRepoPath) return rel;
        if (rel === projectRepoPath) return null;
        if (rel.startsWith(`${projectRepoPath}/`)) return clean(rel.slice(projectRepoPath.length + 1));
        return null;
      }
    }
  }

  return clean(toProjectRelativePath(ctx.svnUrl, rel));
}

/** a/b/c.c → [a, a/b, a/b/c.c]；根不生成 '' */
export function expandAncestors(path: string): string[] {
  const segs = path.split('/').filter(Boolean);
  return segs.map((_, i) => segs.slice(0, i + 1).join('/'));
}

/** changedFiles → 项目相对路径 + 祖先目录；同一提交内去重 */
export function collectIndexPaths(ctx: ProjectPathContext, rawPaths: string[]): string[] {
  const out = new Set<string>();
  for (const raw of rawPaths) {
    const rel = resolveProjectPath(ctx, raw);
    if (!rel) continue;
    for (const path of expandAncestors(rel)) out.add(path);
  }
  return [...out];
}

/** 每个 commit 一条 SQL；路径数组为空时跳过。WHERE 保证乱序/重放不回退 revision。 */
export async function upsertFileLastCommits(
  ds: DataSource,
  projectId: number,
  revision: number,
  paths: string[],
): Promise<void> {
  if (paths.length === 0) return;
  await ds.query(
    `INSERT INTO file_last_commits (project_id, path, revision)
     SELECT $1, p, $2 FROM unnest($3::text[]) AS p
     ON CONFLICT (project_id, path) DO UPDATE
     SET revision = EXCLUDED.revision
     WHERE file_last_commits.revision < EXCLUDED.revision`,
    [projectId, revision, paths],
  );
}
