import { readdirSync } from 'node:fs';
import { join } from 'node:path';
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

/** SVN 标准 trunk 目录名：分支共享 trunk 的祖先提交，其仓库路径在 `trunk/` 前缀下（design §9.5） */
const TRUNK_PREFIX = 'trunk';
/** SVN 约定的分支/标签容器段：其之前的路径是分支的祖先前缀（嵌套分支布局的候选来源） */
const BRANCH_MARKERS = new Set(['branches', 'tags']);

type ExactResolution =
  | { kind: 'project'; projectRepoPath: string; relative: string }
  | { kind: 'root'; projectRepoPath: string }
  | { kind: 'outside'; projectRepoPath: string };

/**
 * **精确前缀**判定（不含祖先前缀回退），返回：
 * - `kind: 'project'`：命中，`relative` 为项目相对路径
 * - `kind: 'root'`：项目根本身（项目根不建索引行）
 * - `kind: 'outside'`：**已判定为项目外** → 调用方走祖先前缀回退
 * - `undefined`：**无法判定**（URL/root 解析失败或编码损坏）→ 调用方走既有回退语义
 */
function resolveExactProjectPath(ctx: ProjectPathContext, rel: string): ExactResolution | undefined {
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
  if (!projectRepoPath) return { kind: 'project', projectRepoPath, relative: rel }; // 项目即仓库根
  if (rel === projectRepoPath) return { kind: 'root', projectRepoPath };           // 项目根不建索引行
  if (rel.startsWith(`${projectRepoPath}/`)) {
    const relative = clean(rel.slice(projectRepoPath.length + 1));
    return relative === null
      ? { kind: 'outside', projectRepoPath }
      : { kind: 'project', projectRepoPath, relative };
  }
  return { kind: 'outside', projectRepoPath };
}

/**
 * 从项目仓库路径推导**祖先提交可能使用的前缀**（最长优先）。
 *
 * 分支的祖先提交与分支共享同一棵文件树，但仓库路径前缀不同：
 * - `branches_mt7620`（分支直接挂在仓库根）→ `['trunk']`
 * - `trunk/NVR_APP/branches/projectMixmultiple` → `['trunk/NVR_APP', 'trunk']`
 *   （祖先提交路径形如 `/trunk/NVR_APP/NVR_UI/...`，去掉 `trunk/NVR_APP/` 才是工作副本相对路径）
 *
 * 只从 `branches`/`tags` 段之前派生候选，**不退化为任意后缀匹配**——后者会让兄弟分支
 * 的同名路径被误收。最终仍以工作副本存在性为准（见 `resolveAncestorFallback`）。
 */
export function ancestorPrefixes(projectRepoPath: string): string[] {
  const segs = projectRepoPath.split('/').filter(Boolean);
  const marker = segs.findIndex((s) => BRANCH_MARKERS.has(s));
  const out: string[] = [];
  if (marker > 0) {
    for (let i = marker; i >= 1; i -= 1) out.push(segs.slice(0, i).join('/'));
  }
  if (!out.includes(TRUNK_PREFIX)) out.push(TRUNK_PREFIX);
  return out;
}

/**
 * 祖先前缀回退（design §9.5 最终裁决）：raw path 去掉某个祖先前缀后的相对路径
 * **确实存在于项目工作副本里**才收。
 *
 * 判据 = **工作副本存在性**，不是提交史交叉验证：分支创建点（fg100 是 r496）之前的
 * 纯祖先文件**从未在 branch 形态的提交里出现过** → 任何以 branch 提交史为基准的
 * 交叉验证都看不见它们（实测索引增量 0）。
 *
 * 也不能用 codegraph 的 `files` 表：codegraph 不索引 `.txt`/`.md` 等非代码文件
 * （fg100 的 files 表里没有 `src/led/sys/Usage.txt`，而它确实在工作副本里）→ 必须 readdir。
 */
function resolveAncestorFallback(
  rel: string,
  projectRepoPath: string,
  knownPaths?: Set<string>,
): string | null {
  if (!knownPaths || knownPaths.size === 0) return null;
  for (const prefix of ancestorPrefixes(projectRepoPath)) {
    if (!rel.startsWith(`${prefix}/`)) continue;
    const stripped = rel.slice(prefix.length + 1);
    if (!stripped) continue;
    if (knownPaths.has(stripped)) return stripped;
  }
  return null;
}

/**
 * svn log -v 的仓库根锚定路径 → 项目相对路径。
 *
 * 判定顺序（design §9.5）：
 * ① **精确前缀**命中（语义完全不变、最严格、优先）：项目相对路径 / 项目根(null) / 项目外
 * ② **祖先前缀回退**：精确判定为项目外时，按 `ancestorPrefixes`（最长优先）去前缀，
 *    剩余相对路径 ∈ `knownPaths`（项目工作副本里的实际路径集合）→ 收下并返回该相对路径
 *    （形态与①完全一致）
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
  if (exact === undefined) return clean(toProjectRelativePath(ctx.svnUrl, rel));
  if (exact.kind === 'project') return exact.relative;
  if (exact.kind === 'root') return null;
  return resolveAncestorFallback(rel, exact.projectRepoPath, knownPaths);
}

/**
 * 收集项目工作副本里的**实际相对路径集合**（`/trunk/` 回退的判据来源）。
 *
 * 工作副本是 `svn_url` 的检出，它的相对路径集合**正是「项目内路径」的定义**——
 * 比任何提交史推导都准（design 第 9.3/9.5 节）。
 *
 * - **必须用文件系统 readdir**，不能用 codegraph 的 `files` 表：codegraph 不索引
 *   `.txt`/`.md` 等非代码文件（fg100 的 files 表里没有 `src/led/sys/Usage.txt`，
 *   而它确实在工作副本里）。
 * - **符号链接只记为条目、不递归**：工作副本里有 600+ 符号链接（其中指向 `.git` 目录的
 *   会把遍历拖进一张巨大的图 → 实测 OOM 2.1GB）。
 * - **跳过隐藏项**（`.` 开头）：与 browse 的 readdir 口径一致（`.svn`/`.codegraph` 不进树）。
 * - 工作副本不存在/读不到 → 返回 `undefined`（安全降级：回退不生效，行为退回旧逻辑）。
 */
export function collectWorkingCopyPaths(root: string): Set<string> | undefined {
  const paths = new Set<string>();
  let rootEntries;
  try {
    rootEntries = readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;   // 工作副本不可用 → 降级
  }
  const walk = (dir: string, base: string): void => {
    let items;
    try {
      items = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.startsWith('.')) continue;
      const rel = base ? `${base}/${item.name}` : item.name;
      paths.add(rel);
      // 符号链接不递归（目录环风险）；其余按目录递归
      if (item.isDirectory()) walk(join(dir, item.name), rel);
    }
  };
  for (const item of rootEntries) {
    if (item.name.startsWith('.')) continue;
    const rel = item.name;
    paths.add(rel);
    if (item.isDirectory()) walk(join(root, item.name), rel);
  }
  return paths;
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
