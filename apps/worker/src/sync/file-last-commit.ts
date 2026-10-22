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

/** SVN 标准 trunk 目录名：分支共享 trunk 的祖先提交，其仓库路径前缀是 `trunk/`（design 第 7 节） */
const TRUNK_PREFIX = 'trunk/';

/**
 * **精确前缀**判定（不含 trunk 回退），三态返回：
 * - `string`：命中，返回项目相对路径
 * - `null`：**已判定为项目外**（含项目根本身——项目根不建索引行）
 * - `undefined`：**无法判定**（URL/root 解析失败或编码损坏）→ 调用方走既有回退语义
 */
function resolveExactProjectPath(ctx: ProjectPathContext, rel: string): string | null | undefined {
  const url = parseUrl(ctx.svnUrl);
  const root = parseUrl(ctx.repositoryRoot);
  if (!url || !root) return undefined;
  const urlSegs = urlPathSegments(url);
  const rootSegs = urlPathSegments(root);
  // 任一侧解码损坏（null）→ 无法判定，交给调用方的回退分支
  if (urlSegs === null || rootSegs === null) return undefined;

  const hasPrefix = urlSegs.length >= rootSegs.length
    && rootSegs.every((seg, i) => urlSegs[i] === seg);
  if (!hasPrefix) return undefined;

  const projectRepoPath = urlSegs.slice(rootSegs.length).join('/');
  if (!projectRepoPath) return rel;                       // 项目即仓库根：全部路径都是项目相对路径
  if (rel === projectRepoPath) return null;                // 项目根不建索引行
  if (rel.startsWith(`${projectRepoPath}/`)) return clean(rel.slice(projectRepoPath.length + 1));
  return null;                                             // 项目外
}

/**
 * `/trunk/` 回退（design 第 7 节最终裁决）：raw path 去掉 `trunk/` 前缀后的相对路径
 * **确实出现在项目已知路径集合 `knownPaths` 里**才收。
 *
 * 关键：**不能**只看「去前缀后像不像项目内路径」——fg100 的 `/trunk/` 提交里
 * 去前缀后的唯一路径共 68033 条，其中只有 7299 条真属于项目（跨提交交叉验证命中），
 * 其余 60734 条是 trunk 独有（工作副本里根本不存在）。无差别收下会让索引虚增。
 */
function resolveTrunkFallback(rel: string, knownPaths?: Set<string>): string | null {
  if (!knownPaths || knownPaths.size === 0) return null;
  if (!rel.startsWith(TRUNK_PREFIX)) return null;
  const stripped = rel.slice(TRUNK_PREFIX.length);
  if (!stripped) return null;
  return knownPaths.has(stripped) ? stripped : null;
}

/**
 * svn log -v 的仓库根锚定路径 → 项目相对路径。
 *
 * 判定顺序（design 第 7.4 节）：
 * ① **精确前缀**命中（语义完全不变、最严格、优先）：项目相对路径 / 项目根(null) / 项目外(null)
 * ② **`/trunk/` 回退**：精确判定为项目外时，若去掉 `trunk/` 后的相对路径 ∈ `knownPaths`
 *    （该项目的跨提交交叉验证集合）→ 收下并返回该相对路径（形态与①完全一致）
 * ③ 都不命中 → null（项目外，丢弃）
 *
 * `knownPaths` **未提供时回退不生效**（保守：留给有全量视野的回填补齐）。
 * 无法判定项目边界时（URL/root 解析失败、编码损坏）→ 回退既有 toProjectRelativePath 语义（不丢弃）。
 */
export function resolveProjectPath(
  ctx: ProjectPathContext,
  raw: string,
  knownPaths?: Set<string>,
): string | null {
  const rel = clean(raw);
  if (!rel) return null;

  const exact = resolveExactProjectPath(ctx, rel);
  if (exact !== undefined) {
    if (exact !== null) return exact;
    return resolveTrunkFallback(rel, knownPaths);
  }

  return clean(toProjectRelativePath(ctx.svnUrl, rel));
}

/**
 * 收集项目的**已知相对路径集合**（`/trunk/` 回退的交叉验证依据）：
 * 该项目 `commits.changed_files` 归一后的**精确前缀命中**结果。
 *
 * 只收精确命中、**不含 `/trunk/` 回退结果**——否则集合会自举（回退结果自己证明自己），
 * 「trunk 独有」的路径就会被误收。
 */
export async function collectKnownProjectPaths(
  ds: DataSource,
  projectId: number,
  ctx: ProjectPathContext,
): Promise<Set<string>> {
  const rows = await ds.query(
    `SELECT DISTINCT e AS raw FROM commits c, jsonb_array_elements_text(c.changed_files) e
     WHERE c.project_id = $1`,
    [projectId],
  );
  const known = new Set<string>();
  for (const row of rows as Array<{ raw: string }>) {
    const rel = clean(row.raw);
    if (!rel) continue;
    const exact = resolveExactProjectPath(ctx, rel);
    if (exact) known.add(exact);
  }
  return known;
}

/**
 * 该批路径里是否存在「需要 `/trunk/` 回退才能归一」的路径：
 * 即**精确判定为项目外**、但形如 `trunk/` 前缀的路径。
 *
 * 实时同步用它在**按需**加载已知路径集合：大多数项目/批次没有 trunk 祖先提交，
 * 不该为它们每轮都付一次历史查询的代价。
 */
export function hasTrunkFallbackCandidate(ctx: ProjectPathContext, rawPaths: string[]): boolean {
  for (const raw of rawPaths) {
    const rel = clean(raw);
    if (!rel) continue;
    if (resolveExactProjectPath(ctx, rel) === null && rel.startsWith(TRUNK_PREFIX)) return true;
  }
  return false;
}

/**
 * 该批路径里**精确前缀命中**的项目相对路径（确认属项目内，可并入已知路径集合）。
 *
 * 与 `collectKnownProjectPaths` 同口径（只收精确命中），所以并入集合不会造成自举。
 */
export function collectExactProjectPaths(ctx: ProjectPathContext, rawPaths: string[]): string[] {
  const out = new Set<string>();
  for (const raw of rawPaths) {
    const rel = clean(raw);
    if (!rel) continue;
    const exact = resolveExactProjectPath(ctx, rel);
    if (exact) out.add(exact);
  }
  return [...out];
}

/** a/b/c.c → [a, a/b, a/b/c.c]；根不生成 '' */
export function expandAncestors(path: string): string[] {
  const segs = path.split('/').filter(Boolean);
  return segs.map((_, i) => segs.slice(0, i + 1).join('/'));
}

/** changedFiles → 项目相对路径 + 祖先目录；同一提交内去重 */
export function collectIndexPaths(
  ctx: ProjectPathContext,
  rawPaths: string[],
  knownPaths?: Set<string>,
): string[] {
  const out = new Set<string>();
  for (const raw of rawPaths) {
    const rel = resolveProjectPath(ctx, raw, knownPaths);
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
