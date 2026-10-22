---
change: browse-file-last-commit
design-doc: docs/superpowers/specs/2026-10-21-browse-file-last-commit-design.md
base-ref: bf99da207b82cecff0fa6d94ceedeadcc3b5d675
archived-with: 2026-10-22-browse-file-last-commit
---

# 目录最后提交信息实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 为代码浏览页与项目详情页的目录列表增加「最后提交版本 / 日志首行 / 时间」，数据来自同步批次维护的物化索引 `file_last_commits`，读取路径不触发 SVN；点击提交信息跳转整修订 diff。

**Architecture:** worker 在既有 `commits` 写入点旁批量维护 `file_last_commits(project_id, path, revision)`（项目相对路径、祖先目录展开、revision 单调 upsert），启动时按 revision 缺口异步回填；`GET /projects/:id/tree` 用一次 `ANY` 查询 join `commits`，以纯增量字段返回 `lastCommit` / `dirLastCommits` / `asOf`；web 新增纯展示 `DirectoryTable`，浏览页与详情页共用，详情页主列改为 `?path=` 驱动的平铺目录。

**Tech Stack:** TypeScript、NestJS、BullMQ、TypeORM + PostgreSQL、Vue 3 + Element Plus + Vite、Vitest、pnpm monorepo。

**Spec:** `docs/superpowers/specs/2026-10-21-browse-file-last-commit-design.md`（实现依据；需求验收以 `openspec/changes/browse-file-last-commit/specs/code-browse/spec.md` 为准）

---

## Global Constraints

- 产物语言：zh-CN。
- Node 必须为 v24；每条测试命令前执行：
  ```bash
  export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
  ```
- 单元测试：`pnpm test:unit`（`vitest run --exclude "**/*.int.spec.ts"`）；定向单测：`pnpm exec vitest run <spec 路径>`。
- web 类型与构建：`pnpm --filter @kb/web build`（`vue-tsc --noEmit && vite build`）。
- 集成测试：`KB_IT=1 pnpm test:int`（`--no-file-parallelism`，真实 PG `kb_test` + Redis + 临时 SVN 仓库；耗时较长）。
- **实现边界：不修改 `products/` 下任何工作副本；只读其代码。** 现有 `apps/worker/test/sync-pipeline.int.spec.ts` 会在测试自身流程中创建/清理 `products/it-products`，执行者不得手工编辑、提交或清理该目录；`products/surveillance/fgv100` 必须保持原样。
- 不修改 `packages/shared/src/svn-path.ts` 的 `toProjectRelativePath`；不改历史页、评审页、MCP 的既有行为。
- `/tree` 只做纯增量字段，`dirs` 始终是 `string[]`；旧 web 忽略新字段，旧 api 缺失新字段时新 web 按 `null` / `{}` / `null` 处理。
- 读路径只查平台缓存，禁止在 `BrowseService.tree` 或 web 中调用 SVN。
- 索引写入失败不得阻断同步；`commits` 写入失败仍按既有语义让该轮同步失败并重试。
- 迁移只新增表，不改既有表；`down` 只删本表。
- 计划不引入 Design Doc 之外的新设计决策；发现冲突记录在文末「实现前需确认」，不自行改设计。
- 执行前工作区已有与本 change 无关的未提交修改；只 `git add` 本任务明确列出的文件，不要提交或回滚其它改动。

---

## 文件结构

| 动作 | 文件 | 责任 |
|---|---|---|
| 新建 | `packages/db/src/migrations/1760000000015-FileLastCommits.ts` | `file_last_commits` 建表/删表 |
| 修改 | `packages/db/src/data-source.ts` | 注册迁移 |
| 新建 | `packages/db/src/migrations/file-last-commits.migration.spec.ts` | 迁移 DDL 与注册断言 |
| 新建 | `apps/worker/src/sync/file-last-commit.ts` | 路径归一、项目边界、祖先展开、单调 upsert |
| 新建 | `apps/worker/src/sync/file-last-commit.spec.ts` | 纯函数与 SQL 单测 |
| 修改 | `packages/svn-client/src/types.ts` | `SvnInfoResult.repositoryRoot?` |
| 修改 | `packages/svn-client/src/client.ts` | 解析 `Repository Root:` |
| 修改 | `packages/svn-client/src/client.spec.ts` | info 解析用例 |
| 修改 | `apps/worker/src/sync/svn-sync.processor.ts` | 同步第 ④ 步写索引、失败隔离、暴露 `repositoryRootOf` |
| 修改 | `apps/worker/src/sync/svn-sync.processor.spec.ts` | 索引 SQL/参数/失败隔离 |
| 新建 | `apps/worker/src/sync/file-last-commit-backfill.ts` | 缺口判定、分页重扫、审计 |
| 新建 | `apps/worker/src/sync/file-last-commit-backfill.spec.ts` | 回填单测 |
| 修改 | `apps/worker/src/sync/worker.service.ts` | 启动异步回填 |
| 修改 | `apps/worker/src/sync/worker.service.spec.ts` | 启动接线源码断言 |
| 修改 | `apps/api/src/browse/browse.service.ts` | `/tree` 索引查询与响应扩展 |
| 新建 | `apps/api/src/browse/browse.service.spec.ts` | `tree()` 单测 |
| 修改 | `apps/web/src/api.ts` | `CommitBrief` / `TreeResp` |
| 新建 | `apps/web/src/api-tree-types.spec.ts` | 类型源码断言 |
| 新建 | `apps/web/src/components/DirectoryTable.vue` | 纯展示三列表格 |
| 新建 | `apps/web/src/components/directory-table.spec.ts` | 列/占位/emit/窄屏断言 |
| 修改 | `apps/web/src/views/BrowseView.vue` | 目录分支接入 `DirectoryTable` |
| 修改 | `apps/web/src/views/project-browse-wiring.spec.ts` | 接线与既有断言更新 |
| 修改 | `apps/web/src/views/ProjectDetailView.vue` | 平铺目录、`?path=`、面包屑、文件树折叠卡 |
| 修改 | `apps/worker/test/sync-pipeline.int.spec.ts` | 索引写入与回填集成 |
| 修改 | `apps/api/test/browse.int.spec.ts` | `/tree` 新字段集成 |
| 新建 | `docs/superpowers/reports/2026-10-21-browse-file-last-commit-verify.md` | 验证报告（部署/回滚顺序） |

---

## 任务与 tasks.md 映射

| 计划任务 | tasks.md | Design Doc |
|---|---|---|
| 任务 1 | 1.1 | §3 数据模型 |
| 任务 2 | 2.1 | §4.1 路径归一与项目边界 |
| 任务 3 | 2.2 | §4.2–4.4 祖先展开、批量 upsert、失败隔离 |
| 任务 4 | 2.3 | §5 存量回填、§5.3 启动方式 |
| 任务 5 | 3.1 | §6 读路径 |
| 任务 6 | 3.2 | §6.1 契约类型 |
| 任务 7 | 4.1 | §7.1 `DirectoryTable` |
| 任务 8 | 4.2 | §7.2 浏览页接入 |
| 任务 9 | 4.3 | §7.3 项目详情页 |
| 任务 10 | 4.4 | §7.4 跳转口径 |
| 任务 11 | 5.1 | §9.3 集成测试 |
| 任务 12 | 5.2 | §9.4 web 验证 |
| 任务 13 | Workflow follow-up | §10 上线与回滚 |

---

## 任务 1：新增 `file_last_commits` 迁移

**对应 tasks.md：** 1.1
**设计依据：** Design Doc §3

**文件：**
- 新建：`packages/db/src/migrations/1760000000015-FileLastCommits.ts`
- 修改：`packages/db/src/data-source.ts`
- 测试：`packages/db/src/migrations/file-last-commits.migration.spec.ts`

**接口：**
- 产出：迁移类 `FileLastCommits1760000000015`，`up` 建表，`down` 删表。
- 产出：`migrations` 数组包含该迁移类。

**关键实现点：**
- 表结构逐字按 Design §3：`project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE`、`path TEXT NOT NULL`、`revision INTEGER NOT NULL`、`PRIMARY KEY (project_id, path)`。
- 不加额外列、不加索引（主键即目录查询索引）、不做回填。
- `down` 使用 `DROP TABLE IF EXISTS file_last_commits`，可重复执行。
- 迁移编号必须是 `1760000000015`（现有最大为 `...014`）。

- [x] **任务 1 · Step 1: 先写失败测试** <!-- comet-task:b1fbec22-0f1a-43e3-8c83-a32b4b1547db -->

```ts
// packages/db/src/migrations/file-last-commits.migration.spec.ts
import { describe, expect, it, vi } from 'vitest';
import { migrations } from '../data-source';
import { FileLastCommits1760000000015 } from './1760000000015-FileLastCommits';

describe('迁移 1760000000015-FileLastCommits', () => {
  it('up 建表：外键级联、revision 非空、主键 (project_id, path)', async () => {
    const q = { query: vi.fn(async () => undefined) };
    await new FileLastCommits1760000000015().up(q as never);
    const sql = String(q.query.mock.calls[0][0]);

    expect(sql).toMatch(/CREATE TABLE file_last_commits/);
    expect(sql).toMatch(/project_id INTEGER NOT NULL REFERENCES projects\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/path TEXT NOT NULL/);
    expect(sql).toMatch(/revision INTEGER NOT NULL/);
    expect(sql).toMatch(/PRIMARY KEY \(project_id, path\)/);
  });

  it('down 幂等删表', async () => {
    const q = { query: vi.fn(async () => undefined) };
    await new FileLastCommits1760000000015().down(q as never);
    expect(String(q.query.mock.calls[0][0])).toMatch(/DROP TABLE IF EXISTS file_last_commits/);
  });

  it('迁移已注册到全局 migrations 数组', () => {
    expect(migrations).toContain(FileLastCommits1760000000015);
  });
});
```

**任务 1 · Step 2: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run packages/db/src/migrations/file-last-commits.migration.spec.ts
```

预期：FAIL，`Cannot find module './1760000000015-FileLastCommits'`。

**任务 1 · Step 3: 写最小实现**

```ts
// packages/db/src/migrations/1760000000015-FileLastCommits.ts
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 目录最后提交物化索引：只存 revision，作者/时间/日志读时 join commits。
 *  主键 (project_id, path) 即 /tree 的目录查询索引；path 为项目相对路径。 */
export class FileLastCommits1760000000015 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE file_last_commits (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      revision INTEGER NOT NULL,
      PRIMARY KEY (project_id, path)
    )`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS file_last_commits`);
  }
}
```

在 `packages/db/src/data-source.ts` 增加 import 并追加到 `migrations`：

```ts
import { FileLastCommits1760000000015 } from './migrations/1760000000015-FileLastCommits';

export const migrations = [
  // ...既有迁移保持不变
  ProjectIndexDirty1760000000014,
  FileLastCommits1760000000015,
];
```

**任务 1 · Step 4: 运行测试确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run packages/db/src/migrations/file-last-commits.migration.spec.ts
pnpm --filter @kb/db build
```

预期：单测 PASS，`tsc` 退出码 0。

**任务 1 · Step 5: 在 dev 库实际执行迁移与回滚**

前置：dev PostgreSQL 已启动（`pnpm dev:pg`）。验证 `up` 与 `down` 都能真实执行：

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm migrate
pnpm --filter @kb/db migration:revert
pnpm migrate
```

预期：三步退出码均 0；最后 `file_last_commits` 表存在。

**任务 1 · Step 6: 提交本任务**

```bash
git add packages/db/src/migrations/1760000000015-FileLastCommits.ts \
  packages/db/src/migrations/file-last-commits.migration.spec.ts \
  packages/db/src/data-source.ts
git commit -m "feat(db): add file_last_commits index table"
```

**完成标准：**
- 迁移类与注册存在，`up/down` 单测通过。
- `pnpm --filter @kb/db build` 通过。
- `pnpm migrate` / `migration:revert` / `pnpm migrate` 在 dev 库均成功。
- 未修改任何既有表。

---

## 任务 2：路径归一纯函数与 `Repository Root` 解析

**对应 tasks.md：** 2.1
**设计依据：** Design Doc §4.1

**文件：**
- 新建：`apps/worker/src/sync/file-last-commit.ts`
- 新建：`apps/worker/src/sync/file-last-commit.spec.ts`
- 修改：`packages/svn-client/src/types.ts`
- 修改：`packages/svn-client/src/client.ts`
- 修改：`packages/svn-client/src/client.spec.ts`

**接口：**
- 产出：
  ```ts
  export interface ProjectPathContext { svnUrl: string; repositoryRoot?: string }
  export function resolveProjectPath(ctx: ProjectPathContext, raw: string): string | null;
  export function expandAncestors(path: string): string[];
  export function collectIndexPaths(ctx: ProjectPathContext, rawPaths: string[]): string[];
  export async function upsertFileLastCommits(
    ds: DataSource, projectId: number, revision: number, paths: string[],
  ): Promise<void>;
  ```
- 修改：`SvnInfoResult` 增加可选 `repositoryRoot?: string`。

**关键实现点：**
- `normalize`：`\` → `/`、折叠连续 `/`、去掉首尾 `/`。
- 只有 `svnUrl` 与 `repositoryRoot` 都能 `new URL()` 解析时才做项目边界判定；`repositoryRoot` 为 origin（pathname `/`）时视为空前缀，项目仓库相对路径就是 `svnUrl` 的全部 path 段。
- `projectRepoPath === ''`（项目即仓库根）→ 归一后的路径原样保留。
- `rel === projectRepoPath` → `null`（项目根不建索引行）；在 `projectRepoPath + '/'` 下 → 去掉前缀；其余 → `null`。
- 无法判定时回退 `toProjectRelativePath(ctx.svnUrl, rel)`，不丢弃项目外路径。
- 空串、`.`、`..`、含空 segment 的结果一律丢弃。
- 祖先展开 `a/b/c.c` → `['a', 'a/b', 'a/b/c.c']`，不含根 `''`；同一提交内用 `Set` 去重。
- `upsertFileLastCommits` 路径数组为空时直接返回；SQL 逐字按 Design §4.3，带 `WHERE file_last_commits.revision < EXCLUDED.revision`。
- `info()` 解析 `Repository Root:`，缺失或空串时 `repositoryRoot: undefined`。

- [x] **任务 2 · Step 1: 先写纯函数失败测试** <!-- comet-task:556b6fa8-f1a9-406e-b4f2-f81c8a7e9b09 -->

```ts
// apps/worker/src/sync/file-last-commit.spec.ts
import { describe, expect, it } from 'vitest';
import {
  collectIndexPaths,
  expandAncestors,
  resolveProjectPath,
  type ProjectPathContext,
} from './file-last-commit';

const ctx = (svnUrl: string, repositoryRoot?: string): ProjectPathContext => ({ svnUrl, repositoryRoot });

describe('resolveProjectPath：项目边界与归一', () => {
  it('项目即仓库根：所有仓库路径都是项目相对路径', () => {
    expect(resolveProjectPath(ctx('https://svn.example/repo', 'https://svn.example/repo'), '/a/b.c')).toBe('a/b.c');
  });

  it('项目子目录：只保留项目前缀下路径，项目根与兄弟目录丢弃', () => {
    const c = ctx('https://svn.example/repo/trunk/proj', 'https://svn.example/repo');
    expect(resolveProjectPath(c, '/trunk/proj/a.c')).toBe('a.c');
    expect(resolveProjectPath(c, '/trunk/proj/src/b.c')).toBe('src/b.c');
    expect(resolveProjectPath(c, '/trunk/proj')).toBeNull();
    expect(resolveProjectPath(c, '/trunk/other/a.c')).toBeNull();
  });

  it('仓库根只有 origin（pathname 为空）：前缀判定仍成立', () => {
    expect(resolveProjectPath(ctx('https://svn.example/repo', 'https://svn.example'), '/repo/a.c')).toBe('a.c');
  });

  it('前导 /、反斜杠、重复 / 与尾随 / 归一', () => {
    const c = ctx('https://svn.example/repo/trunk/proj', 'https://svn.example/repo');
    expect(resolveProjectPath(c, '\\trunk\\proj\\src\\a.c')).toBe('src/a.c');
    expect(resolveProjectPath(c, '//trunk//proj//a.c/')).toBe('a.c');
  });

  it('空输入、空段、. 与 .. 丢弃', () => {
    const c = ctx('https://svn.example/repo', 'https://svn.example/repo');
    expect(resolveProjectPath(c, '')).toBeNull();
    expect(resolveProjectPath(c, '/')).toBeNull();
    expect(resolveProjectPath(c, 'a/./b.c')).toBeNull();
    expect(resolveProjectPath(c, 'a/../b.c')).toBeNull();
    expect(resolveProjectPath(c, 'a//b.c')).toBe('a/b.c');
  });

  it('repositoryRoot 缺失或 svnUrl 非 URL：回退 toProjectRelativePath', () => {
    expect(resolveProjectPath(ctx('https://svn.example/repo/proj'), '/trunk/repo/proj/a.c')).toBe('a.c');
    expect(resolveProjectPath(ctx('/local/repo'), '/a/b.c')).toBe('a/b.c');
  });
});

describe('expandAncestors / collectIndexPaths', () => {
  it('祖先目录逐级展开，不含根', () => {
    expect(expandAncestors('a/b/c.c')).toEqual(['a', 'a/b', 'a/b/c.c']);
    expect(expandAncestors('a.c')).toEqual(['a.c']);
  });

  it('跨路径去重且丢弃项目外路径', () => {
    const c = ctx('https://svn.example/repo/trunk/proj', 'https://svn.example/repo');
    expect(collectIndexPaths(c, ['/trunk/proj/a/b.c', '/trunk/proj/a/b.c', '/trunk/other/x.c']))
      .toEqual(['a', 'a/b.c']);
  });
});
```

**任务 2 · Step 2: 先写 `info()` 失败测试**

在 `packages/svn-client/src/client.spec.ts` 内追加：

```ts
it('info 解析 Repository Root（纯增量）', async () => {
  spawnMock.mockImplementation(() => fakeProcess(0,
    'Path: trunk\nURL: https://svn.example/repo/trunk\nRepository Root: https://svn.example/repo\nRevision: 42\n', ''));
  const r = await new SvnClient().info('https://svn.example/repo/trunk');
  expect(r).toEqual({
    url: 'https://svn.example/repo/trunk',
    revision: 42,
    repositoryRoot: 'https://svn.example/repo',
  });
});

it('info 无 Repository Root 行 → repositoryRoot 为 undefined', async () => {
  spawnMock.mockImplementation(() => fakeProcess(0,
    'URL: https://svn.example/repo/trunk\nRevision: 42\n', ''));
  const r = await new SvnClient().info('https://svn.example/repo/trunk');
  expect(r.repositoryRoot).toBeUndefined();
});
```

**任务 2 · Step 3: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/worker/src/sync/file-last-commit.spec.ts packages/svn-client/src/client.spec.ts
```

预期：FAIL，`file-last-commit` 模块不存在；`repositoryRoot` 断言失败。

**任务 2 · Step 4: 写最小实现**

```ts
// apps/worker/src/sync/file-last-commit.ts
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

function urlPathSegments(u: URL): string[] {
  return decodeURIComponent(u.pathname).replace(/\/+$/, '').split('/').filter(Boolean);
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
```

```ts
// packages/svn-client/src/types.ts
export interface SvnInfoResult { url: string; revision: number; repositoryRoot?: string }
```

```ts
// packages/svn-client/src/client.ts — info() 内
const line = stdout.split('\n').find((l) => l.startsWith('URL:'));
const revLine = stdout.split('\n').find((l) => l.startsWith('Revision:'));
const rootLine = stdout.split('\n').find((l) => l.startsWith('Repository Root:'));
return {
  url: line?.slice(4).trim() ?? url,
  revision: Number(revLine?.split(':')[1] ?? 0),
  repositoryRoot: rootLine?.slice('Repository Root:'.length).trim() || undefined,
};
```

**任务 2 · Step 5: 运行测试确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/worker/src/sync/file-last-commit.spec.ts packages/svn-client/src/client.spec.ts
```

预期：两个 spec 全 PASS。

**任务 2 · Step 6: 提交本任务**

```bash
git add apps/worker/src/sync/file-last-commit.ts \
  apps/worker/src/sync/file-last-commit.spec.ts \
  packages/svn-client/src/types.ts \
  packages/svn-client/src/client.ts \
  packages/svn-client/src/client.spec.ts
git commit -m "feat(worker): resolve project-relative svn paths for file index"
```

**完成标准：**
- 仓库根、项目子目录、兄弟路径、子树相对、根级文件、非 URL、重复路径、空输入、`.`/`..` 均有断言且通过。
- `SvnInfoResult.repositoryRoot` 为可选字段，既有 `info()` 调用点无需改动。
- `toProjectRelativePath` 未被修改。
- `upsertFileLastCommits` SQL 与 Design §4.3 逐字一致，空数组不发语句。

---

## 任务 3：同步第 ④ 步写入索引与失败隔离

**对应 tasks.md：** 2.2
**设计依据：** Design Doc §4.2、§4.3、§4.4

**文件：**
- 修改：`apps/worker/src/sync/svn-sync.processor.ts`
- 修改：`apps/worker/src/sync/svn-sync.processor.spec.ts`

**接口：**
- 消费：任务 2 的 `collectIndexPaths`、`upsertFileLastCommits`、`SvnInfoResult.repositoryRoot`。
- 产出：同步每个 commit 后写一次 `file_last_commits`；失败写审计 `{ phase: 'file-revisions-index', revision, message }`，不 rethrow。

**关键实现点：**
- 第 ④ 步只调用一次 `svn info`，同时拿到 `revision`（仓库 youngest）与 `repositoryRoot`。
- 每条 commit 完成 `commits` upsert 后立即 `collectIndexPaths` + `upsertFileLastCommits`；同一 commit 只发一条索引语句（路径为空时零条）。
- 索引写入的 `try/catch` 包在单个 commit 内；失败时嵌套 `try/catch` 写审计，审计失败也不覆盖原异常；随后 `logWarn`，继续下一条 commit 与游标推进。
- 不改 `commits` upsert SQL、游标逻辑与终态回写。

- [x] **任务 3 · Step 1: 扩展测试 fake 并先写失败测试** <!-- comet-task:18bb458c-c35e-4e05-a551-727d359ab7be -->

在 `svn-sync.processor.spec.ts` 顶部增加记录数组：

```ts
const indexWrites: Array<{ sql: string; params: unknown[] }> = [];
```

`makeDs` 增加分支（并新增 `indexFails` 参数）：

```ts
function makeDs(project: ProjectEntity, lockOk = true, indexFails = false): DataSource {
  // ...既有 repo / runner 保持不变
  return {
    getRepository: vi.fn(() => repo),
    createQueryRunner: vi.fn(() => lastRunner),
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('INSERT INTO sync_events')) {
        const [projectId, kind, status, detail] = params as [number, string, string, string];
        expect(projectId).toBe(7);
        events.push({ kind, status, detail });
        return [];
      }
      if (sql.startsWith('INSERT INTO file_last_commits')) {
        if (indexFails) throw new Error('index write boom');
        indexWrites.push({ sql, params: params ?? [] });
        return [];
      }
      if (sql.startsWith('SELECT slug FROM products')) return [{ slug: 'surveillance' }];
      return [];
    }),
  } as unknown as DataSource;
}
```

`beforeEach` 增加 `indexWrites.length = 0;`。追加用例：

```ts
it('commits 写入后按 commit 写索引：项目外路径丢弃、祖先目录展开、每个 commit 一条 SQL', async () => {
  (svn.info as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
    url: 'https://svn.example/repo', revision: 110, repositoryRoot: 'https://svn.example',
  });
  (svn.log as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
    { revision: 101, author: 'a', date: '2026-01-01T00:00:00Z', message: 'm1',
      changedFiles: ['/repo/src/a.c', '/other/b.c'] },
    { revision: 105, author: 'b', date: '2026-01-02T00:00:00Z', message: 'm2',
      changedFiles: ['/repo/src'] },
  ]);
  const p = new SvnSyncProcessor(makeDs(fakeProject()), null, svn as never, cg() as never, '/repo/products', () => true);

  await p.process(job());

  expect(indexWrites).toHaveLength(2);
  expect(indexWrites[0].params).toEqual([7, 101, ['src', 'src/a.c']]);
  expect(indexWrites[1].params).toEqual([7, 105, ['src']]);
  expect(indexWrites[0].sql).toContain('WHERE file_last_commits.revision < EXCLUDED.revision');
  expect(indexWrites[0].sql).toContain('unnest($3::text[])');
});

it('索引写入失败：同步仍成功、commits 照常写入、审计 phase=file-revisions-index', async () => {
  // vitest 2.1.9 的 vi.clearAllMocks() 不会重置实现体与 mockResolvedValueOnce 队列
  // （已实测），故本用例沿用文件顶部 svn.info / svn.log 的默认实现即可。
  const p = new SvnSyncProcessor(
    makeDs(fakeProject(), true, true), null, svn as never, cg() as never, '/repo/products', () => true,
  );

  await expect(p.process(job())).resolves.toBeUndefined();

  expect(events.some((e) => e.kind === 'svn' && e.status === 'error'
    && e.detail.includes('file-revisions-index'))).toBe(true);
  expect(projectUpdates.some((u) => u.status === 'ready')).toBe(true);
});
```

> `projectUpdates` 由既有 `makeDs` 的 `repo.update` 记录，复用即可。

**任务 3 · Step 2: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/worker/src/sync/svn-sync.processor.spec.ts
```

预期：FAIL，`indexWrites` 长度为 0。

**任务 3 · Step 3: 写最小实现**

在 `svn-sync.processor.ts` 顶部增加：

```ts
import { collectIndexPaths, upsertFileLastCommits } from './file-last-commit';
```

把第 ④ 步的 info 调用改为：

```ts
const info = await this.svn.info(project.svnUrl, auth);
const repoYoungest = info.revision;
const pathCtx = { svnUrl: project.svnUrl, repositoryRoot: info.repositoryRoot };
```

在 `for (const e of entries)` 内、`commits` upsert 之后追加：

```ts
const paths = collectIndexPaths(pathCtx, e.changedFiles ?? []);
try {
  await upsertFileLastCommits(this.ds, project.id, e.revision, paths);
} catch (err) {
  try {
    await writeAudit(this.ds, project.id, 'svn', 'error', {
      phase: 'file-revisions-index',
      revision: e.revision,
      message: String(err).slice(0, 300),
    });
  } catch {
    /* 审计失败也不得覆盖原始异常 */
  }
  logWarn('worker', `项目 ${project.id} 最后提交索引写入失败（不阻断同步）：${String(err).slice(0, 300)}`);
}
```

**任务 3 · Step 4: 运行测试确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/worker/src/sync/svn-sync.processor.spec.ts
```

预期：既有用例与新增用例全 PASS。

**任务 3 · Step 5: 提交本任务**

```bash
git add apps/worker/src/sync/svn-sync.processor.ts apps/worker/src/sync/svn-sync.processor.spec.ts
git commit -m "feat(worker): index file last commits during svn sync"
```

**完成标准：**
- 每个 commit 在 `commits` upsert 后写一次索引；项目外路径被丢弃；祖先目录展开且去重。
- 索引 SQL 带单调条件；空路径不发语句。
- 索引写入抛错时 `process()` 仍 resolve，审计 `phase=file-revisions-index`，`commits` 与终态回写照常。
- 既有同步用例全部通过。

---

## 任务 4：启动异步存量回填

**对应 tasks.md：** 2.3
**设计依据：** Design Doc §5.1、§5.2、§5.3

**文件：**
- 新建：`apps/worker/src/sync/file-last-commit-backfill.ts`
- 新建：`apps/worker/src/sync/file-last-commit-backfill.spec.ts`
- 修改：`apps/worker/src/sync/svn-sync.processor.ts`（新增公开 `repositoryRootOf`）
- 修改：`apps/worker/src/sync/worker.service.ts`
- 修改：`apps/worker/src/sync/worker.service.spec.ts`

**接口：**
- 产出：
  ```ts
  export interface RepositoryRootResolver {
    repositoryRootOf(project: ProjectEntity): Promise<string | undefined>;
  }
  export async function runFileLastCommitBackfill(
    ds: DataSource,
    resolver: RepositoryRootResolver,
  ): Promise<void>;
  ```
- 产出：`SvnSyncProcessor.repositoryRootOf(project): Promise<string | undefined>`。
- 产出：`SyncWorkerService.onModuleInit` 中 `void this.backfillFileLastCommits(processor)`。

**关键实现点：**
- 缺口 SQL 逐字按 Design §5.1：`max(commits.revision)` 对比 `max(file_last_commits.revision)`，无索引行或落后才回填。
- 对每个欠回填项目只做一次 `svn info` 取 `Repository Root`；失败时 `repositoryRoot` 为 `undefined`，回退 `toProjectRelativePath` 继续回填。
- 分页 SQL 逐字按 Design §5.2：`WHERE project_id = $1 AND id > $cursor ORDER BY id LIMIT 1000`，游标取本批最后一条 `id`。
- 每批复用任务 2/3 的 `collectIndexPaths` + `upsertFileLastCommits`；重复执行由单调条件跳过。
- 单项目失败：写 error 审计 + `logWarn`，中止该项目本轮，继续下一个项目。
- 成功审计：`kind='svn'`、`status='info'`、`detail={ phase:'file-revisions-backfill', scanned, written }`（只放计数）。
- 回填不阻塞队列：`onModuleInit` 中 `void` 调用，不新增队列/job。

- [x] **任务 4 · Step 1: 先写回填失败测试** <!-- comet-task:f99eb07e-1cdc-42e9-970f-21a4c6ca498c -->

```ts
// apps/worker/src/sync/file-last-commit-backfill.spec.ts
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { ProjectEntity } from '@kb/db';
import { runFileLastCommitBackfill } from './file-last-commit-backfill';

const project = {
  id: 7, svnUrl: 'https://svn.example/repo/proj',
} as ProjectEntity;

interface Write { sql: string; params: unknown[] }

function makeDs(opts: {
  gapIds?: number[];
  pages?: Array<Array<{ id: number; revision: number; changed_files: string[] }>>;
  audits?: Array<{ status: string; detail: Record<string, unknown> }>;
  writes?: Write[];
  failProjectIds?: number[];
} = {}) {
  const writes = opts.writes ?? [];
  const audits = opts.audits ?? [];
  const pages = [...(opts.pages ?? [])];
  const gapIds = opts.gapIds ?? [7];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM projects p')) return gapIds.map((id) => ({ id }));
      if (sql.startsWith('SELECT id, revision, changed_files')) {
        if ((opts.failProjectIds ?? []).includes(Number(params[0]))) throw new Error('commit scan boom');
        return pages.shift() ?? [];
      }
      if (sql.startsWith('INSERT INTO file_last_commits')) {
        writes.push({ sql, params });
        return [];
      }
      if (sql.startsWith('INSERT INTO sync_events')) {
        audits.push({ status: String(params[2]), detail: JSON.parse(String(params[3])) });
        return [];
      }
      return [];
    }),
    getRepository: vi.fn(() => ({
      findOneByOrFail: vi.fn(async ({ id }: { id: number }) => ({ ...project, id })),
    })),
  } as unknown as DataSource;
  return { ds, writes, audits };
}

describe('runFileLastCommitBackfill', () => {
  it('缺口判定 SQL、1000/批分页与成功审计', async () => {
    const { ds, writes, audits } = makeDs({
      pages: [
        [{ id: 11, revision: 1, changed_files: ['/proj/a.c'] }],
        [],
      ],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/repo') };

    await runFileLastCommitBackfill(ds, resolver);

    const gapSql = String((ds.query as unknown as { mock: { calls: Array<[string]> } }).mock.calls[0][0]);
    expect(gapSql).toContain('LEFT JOIN');
    expect(gapSql).toContain('f.max_rev < c.max_rev');
    const pageCalls = (ds.query as unknown as { mock: { calls: Array<[string, unknown[]]> } }).mock.calls
      .filter(([sql]) => sql.startsWith('SELECT id, revision, changed_files'));
    expect(pageCalls[0][0]).toContain('LIMIT 1000');
    expect(pageCalls[0][1]).toEqual([7, 0]);
    expect(pageCalls[1][1]).toEqual([7, 11]);
    expect(writes[0].params).toEqual([7, 1, ['a.c']]);
    expect(audits).toContainEqual({
      status: 'info',
      detail: { phase: 'file-revisions-backfill', scanned: 1, written: 1 },
    });
  });

  it('重复执行结果不变（单调 upsert）', async () => {
    const state = new Map<string, number>();
    const writes: Write[] = [];
    const ds = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('FROM projects p')) return [{ id: 7 }];
        if (sql.startsWith('SELECT id, revision, changed_files')) {
          // 第二批（游标 11 之后）必须为空，否则回填循环不会终止
          return Number(params[1]) === 0
            ? [{ id: 11, revision: 1, changed_files: ['/proj/a.c'] }]
            : [];
        }
        if (sql.startsWith('INSERT INTO file_last_commits')) {
          writes.push({ sql, params });
          for (const p of params[2] as string[]) {
            if ((state.get(p) ?? 0) < Number(params[1])) state.set(p, Number(params[1]));
          }
          return [];
        }
        return [];
      }),
      getRepository: vi.fn(() => ({ findOneByOrFail: vi.fn(async () => project) })),
    } as unknown as DataSource;
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/repo') };

    await runFileLastCommitBackfill(ds, resolver);
    const first = new Map(state);
    await runFileLastCommitBackfill(ds, resolver);

    expect(writes).toHaveLength(2);
    expect(state).toEqual(first);
  });

  it('svn info 失败：回退 toProjectRelativePath，仍完成回填', async () => {
    const { ds, writes } = makeDs({
      pages: [[{ id: 11, revision: 1, changed_files: ['/proj/a.c'] }], []],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => { throw new Error('svn down'); }) };

    await runFileLastCommitBackfill(ds, resolver);

    expect(writes[0].params).toEqual([7, 1, ['a.c']]);
  });

  it('单项目失败不影响下一个项目', async () => {
    const { ds, writes, audits } = makeDs({
      gapIds: [7, 8],
      pages: [[{ id: 21, revision: 2, changed_files: ['/proj/b.c'] }], []],
      failProjectIds: [7],
    });
    const resolver = { repositoryRootOf: vi.fn(async () => 'https://svn.example/repo') };

    await runFileLastCommitBackfill(ds, resolver);

    expect(audits.some((a) => a.status === 'error'
      && a.detail.phase === 'file-revisions-backfill')).toBe(true);
    expect(writes.some((w) => Number(w.params[0]) === 8)).toBe(true);
  });
});
```

**任务 4 · Step 2: 先写 worker 启动接线断言**

在 `apps/worker/src/sync/worker.service.spec.ts` 追加：

```ts
it('启动时异步触发最后提交索引回填，不阻塞 Worker 就绪', () => {
  const src = readFileSync(join(__dirname, 'worker.service.ts'), 'utf8');
  expect(src).toMatch(/void this\.backfillFileLastCommits\(processor\)/);
  expect(src).toMatch(/runFileLastCommitBackfill\(this\.ds, processor\)/);
});
```

**任务 4 · Step 3: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/worker/src/sync/file-last-commit-backfill.spec.ts apps/worker/src/sync/worker.service.spec.ts
```

预期：FAIL，回填模块不存在；启动接线断言失败。

**任务 4 · Step 4: 写最小实现**

```ts
// apps/worker/src/sync/file-last-commit-backfill.ts
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import { logWarn } from '@kb/shared';
import { writeAudit } from './audit';
import { collectIndexPaths, upsertFileLastCommits } from './file-last-commit';

export interface RepositoryRootResolver {
  repositoryRootOf(project: ProjectEntity): Promise<string | undefined>;
}

const GAP_SQL = `SELECT p.id
FROM projects p
JOIN (SELECT project_id, max(revision) AS max_rev FROM commits GROUP BY project_id) c
  ON c.project_id = p.id
LEFT JOIN (SELECT project_id, max(revision) AS max_rev FROM file_last_commits GROUP BY project_id) f
  ON f.project_id = p.id
WHERE f.max_rev IS NULL OR f.max_rev < c.max_rev`;

/**
 * 启动期一次性回填：只扫 commits 缓存，不遍历 SVN 历史。
 * 每个欠回填项目做一次 svn info 取 Repository Root（失败则回退既有归一）；
 * 按 commits.id 升序 1000/批，重复执行由单调 upsert 保证幂等。
 */
export async function runFileLastCommitBackfill(
  ds: DataSource,
  resolver: RepositoryRootResolver,
): Promise<void> {
  const gaps: Array<{ id: number }> = await ds.query(GAP_SQL);
  const repo = ds.getRepository(ProjectEntity);

  for (const gap of gaps) {
    let project: ProjectEntity;
    try {
      project = await repo.findOneByOrFail({ id: gap.id });
    } catch {
      continue;
    }

    let repositoryRoot: string | undefined;
    try {
      repositoryRoot = await resolver.repositoryRootOf(project);
    } catch (e) {
      logWarn('worker', `项目 ${project.id} 回填取 Repository Root 失败，回退项目相对归一：${String(e).slice(0, 300)}`);
    }
    const ctx = { svnUrl: project.svnUrl, repositoryRoot };

    let cursor = 0;
    let scanned = 0;
    let written = 0;
    try {
      for (;;) {
        const batch: Array<{ id: number; revision: number; changed_files: string[] | null }> = await ds.query(
          `SELECT id, revision, changed_files
           FROM commits
           WHERE project_id = $1 AND id > $2
           ORDER BY id
           LIMIT 1000`,
          [project.id, cursor],
        );
        if (batch.length === 0) break;
        for (const commit of batch) {
          const paths = collectIndexPaths(ctx, commit.changed_files ?? []);
          await upsertFileLastCommits(ds, project.id, commit.revision, paths);
          scanned += 1;
          written += paths.length;
        }
        cursor = batch[batch.length - 1].id;
      }
      await writeAudit(ds, project.id, 'svn', 'info', {
        phase: 'file-revisions-backfill', scanned, written,
      });
    } catch (e) {
      try {
        await writeAudit(ds, project.id, 'svn', 'error', {
          phase: 'file-revisions-backfill', message: String(e).slice(0, 300),
        });
      } catch {
        /* 审计失败不覆盖原始异常 */
      }
      logWarn('worker', `项目 ${project.id} 最后提交索引回填失败（下次启动重试）：${String(e).slice(0, 300)}`);
    }
  }
}
```

在 `svn-sync.processor.ts` 的 `resolveAuth` 附近增加公开方法：

```ts
/** 回填用：复用同步同款凭据，取仓库根（只调用一次 svn info） */
async repositoryRootOf(project: ProjectEntity): Promise<string | undefined> {
  const auth = await this.resolveAuth(project);
  return (await this.svn.info(project.svnUrl, auth)).repositoryRoot;
}
```

在 `worker.service.ts` 中：

```ts
import { runFileLastCommitBackfill } from './file-last-commit-backfill';

// 类内新增：
private async backfillFileLastCommits(processor: SvnSyncProcessor): Promise<void> {
  try {
    await runFileLastCommitBackfill(this.ds, processor);
  } catch (e) {
    logWarn('worker', `最后提交索引回填失败（不影响同步）：${String(e).slice(0, 300)}`);
  }
}

// onModuleInit 内、worker 创建之后：
void this.backfillFileLastCommits(processor);
```

**任务 4 · Step 5: 运行测试确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/worker/src/sync/file-last-commit-backfill.spec.ts apps/worker/src/sync/worker.service.spec.ts apps/worker/src/sync/svn-sync.processor.spec.ts
```

预期：全 PASS。

**任务 4 · Step 6: 提交本任务**

```bash
git add apps/worker/src/sync/file-last-commit-backfill.ts \
  apps/worker/src/sync/file-last-commit-backfill.spec.ts \
  apps/worker/src/sync/svn-sync.processor.ts \
  apps/worker/src/sync/worker.service.ts \
  apps/worker/src/sync/worker.service.spec.ts
git commit -m "feat(worker): backfill file last commits on startup"
```

**完成标准：**
- 缺口 SQL、分页 SQL、1000/批、审计字段与 Design §5.1/§5.2 一致。
- `svn info` 失败时回退 `toProjectRelativePath` 并继续。
- 单项目失败写 error 审计后继续下一个项目；重复执行结果不变。
- `onModuleInit` 用 `void` 启动回填，不阻塞 Worker 就绪，不新增队列。

---

## 任务 5：`BrowseService.tree` 扩展读路径

**对应 tasks.md：** 3.1
**设计依据：** Design Doc §6.1、§6.2、§6.3

**文件：**
- 修改：`apps/api/src/browse/browse.service.ts`
- 新建：`apps/api/src/browse/browse.service.spec.ts`

**接口：**
- 产出：
  ```ts
  export interface CommitBrief { revision: number; author: string; date: string; message: string }
  export interface TreeResp {
    dirs: string[];
    files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
    dirLastCommits: Record<string, CommitBrief>;
    asOf: string | null;
  }
  ```
- `tree(projectId: number, rel: string): Promise<TreeResp>`。

**关键实现点：**
- `readdir` 与 `stat` 逻辑、排序、隐藏项过滤、安全收口全部保持不变。
- 组装当前目录全部条目路径（`rel ? `${rel}/${name}` : name`，rel 先规范化为去首尾斜杠）后，与 `queryAsOf` 并行执行。
- 索引 SQL 逐字按 Design §6.2，`LEFT(c.message, 200)`；join 不到的行不返回，对应条目 `null`。
- `message` 为 `NULL` → `''`；`commit_date` → `new Date(...).toISOString()`。
- `dirs` 保持 `string[]`；`dirLastCommits` 只包含命中索引的目录名。
- 空目录 / 全部未版本化仍返回 `{ dirs, files, dirLastCommits: {}, asOf }`，不报错。
- `asOf` 复用 `@kb/kb-core` 的 `queryAsOf`（仓库实际包名），不取 `max(commit_date)`。

- [x] **任务 5 · Step 1: 先写失败测试** <!-- comet-task:dcc88037-5a84-499c-90d6-3412f92eb888 -->

```ts
// apps/api/src/browse/browse.service.spec.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';

const fsMocks = vi.hoisted(() => ({
  readdir: vi.fn(),
  stat: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  readdir: fsMocks.readdir,
  stat: fsMocks.stat,
  open: vi.fn(),
  readFile: vi.fn(),
}));

vi.mock('../common/project-row', () => ({
  getProjectRow: vi.fn(async () => ({ id: 7, svn_url: 'https://svn.example/repo', product_slug: 'p', slug: 's' })),
  workdirOf: vi.fn(() => '/wc'),
}));

vi.mock('./safe-path', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./safe-path')>();
  return { ...actual, assertRealpathInside: vi.fn(async () => undefined) };
});

import { BrowseService } from './browse.service';

function dirent(name: string, kind: 'dir' | 'file') {
  return { name, isDirectory: () => kind === 'dir', isFile: () => kind === 'file' };
}

function makeDs(indexRows: unknown[], asOfRows: unknown[] = [{ t: '2026-10-20T10:00:00Z' }]) {
  return {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM file_last_commits f')) return indexRows;
      if (sql.includes('FROM sync_events')) return asOfRows;
      return [];
    }),
  } as unknown as DataSource;
}

function callsOf(ds: DataSource) {
  return (ds.query as unknown as { mock: { calls: Array<[string, unknown[]]> } }).mock.calls;
}

describe('BrowseService.tree：最后提交信息', () => {
  beforeEach(() => {
    fsMocks.readdir.mockReset();
    fsMocks.stat.mockReset();
  });

  it('文件与目录命中索引：返回 lastCommit / dirLastCommits / asOf，dirs 仍是 string[]', async () => {
    fsMocks.readdir.mockResolvedValue([dirent('sub', 'dir'), dirent('a.c', 'file')]);
    fsMocks.stat.mockResolvedValue({ size: 12 });
    const ds = makeDs([
      { path: 'sub', revision: 2, author: 'bob', commit_date: '2026-10-20T09:30:00Z', message: 'dir change' },
      { path: 'a.c', revision: 1, author: 'alice', commit_date: '2026-10-20T09:00:00Z', message: 'first' },
    ]);

    const r = await new BrowseService(ds).tree(7, '');

    expect(r.dirs).toEqual(['sub']);
    expect(typeof r.dirs[0]).toBe('string');
    expect(r.files).toEqual([{
      name: 'a.c', size: 12,
      lastCommit: { revision: 1, author: 'alice', date: '2026-10-20T09:00:00.000Z', message: 'first' },
    }]);
    expect(r.dirLastCommits).toEqual({
      sub: { revision: 2, author: 'bob', date: '2026-10-20T09:30:00.000Z', message: 'dir change' },
    });
    expect(r.asOf).toBe('2026-10-20T10:00:00.000Z');

    const idx = callsOf(ds).find(([sql]) => sql.includes('FROM file_last_commits f'))!;
    expect(idx[1]).toEqual([7, ['sub', 'a.c']]);
    expect(idx[0]).toContain('LEFT(c.message, 200)');
  });

  it('索引缺失 / join 缺失：lastCommit 为 null，目录映射为空对象', async () => {
    fsMocks.readdir.mockResolvedValue([dirent('sub', 'dir'), dirent('a.c', 'file')]);
    fsMocks.stat.mockResolvedValue({ size: 1 });
    const ds = makeDs([], [{ t: null }]);

    const r = await new BrowseService(ds).tree(7, '');

    expect(r.files[0].lastCommit).toBeNull();
    expect(r.dirLastCommits).toEqual({});
    expect(r.asOf).toBeNull();
  });

  it('空目录：仍返回完整结构，且只查 asOf、不查索引', async () => {
    fsMocks.readdir.mockResolvedValue([]);
    const ds = makeDs([]);

    const r = await new BrowseService(ds).tree(7, '');

    expect(r).toEqual({ dirs: [], files: [], dirLastCommits: {}, asOf: '2026-10-20T10:00:00.000Z' });
    expect(callsOf(ds).some(([sql]) => sql.includes('FROM file_last_commits f'))).toBe(false);
  });

  it('子目录 rel 拼出项目相对路径；message 为 NULL 归一为空串', async () => {
    fsMocks.readdir.mockResolvedValue([dirent('b.c', 'file')]);
    fsMocks.stat.mockResolvedValue({ size: 3 });
    const ds = makeDs([
      { path: 'sub/b.c', revision: 5, author: 'c', commit_date: '2026-10-20T08:00:00Z', message: null },
    ]);

    const r = await new BrowseService(ds).tree(7, 'sub');

    expect(r.files[0].lastCommit).toEqual({
      revision: 5, author: 'c', date: '2026-10-20T08:00:00.000Z', message: '',
    });
    const idx = callsOf(ds).find(([sql]) => sql.includes('FROM file_last_commits f'))!;
    expect(idx[1]).toEqual([7, ['sub/b.c']]);
  });
});
```

**任务 5 · Step 2: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/api/src/browse/browse.service.spec.ts
```

预期：FAIL，`r.files[0].lastCommit` 不存在 / 返回结构不含 `dirLastCommits`。

**任务 5 · Step 3: 写最小实现**

```ts
// apps/api/src/browse/browse.service.ts
import { queryAsOf } from '@kb/kb-core';

export interface CommitBrief {
  revision: number;
  author: string;
  date: string;      // ISO
  message: string;   // 服务端截到 200 字符
}

export interface TreeResp {
  dirs: string[];
  files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
  dirLastCommits: Record<string, CommitBrief>;
  asOf: string | null;
}

interface IndexRow {
  path: string;
  revision: number;
  author: string | null;
  commit_date: Date | string;
  message: string | null;
}
```

把 `tree()` 的返回段替换为：

```ts
async tree(projectId: number, rel: string): Promise<TreeResp> {
  // ...前半段 getProjectRow / safeAbs / guard / readdir / dirs / files / 排序保持不变

  const base = (rel ?? '')
    .replaceAll('\\', '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '');
  const entryPath = (name: string) => (base ? `${base}/${name}` : name);
  const entryPaths = [
    ...dirs.map(entryPath),
    ...files.map((f) => entryPath(f.name)),
  ];

  const [rows, asOf] = await Promise.all([
    entryPaths.length
      ? this.ds.query(
          `SELECT f.path, f.revision, c.author, c.commit_date, LEFT(c.message, 200) AS message
           FROM file_last_commits f
           JOIN commits c ON c.project_id = f.project_id AND c.revision = f.revision
           WHERE f.project_id = $1 AND f.path = ANY($2::text[])`,
          [projectId, entryPaths],
        ) as Promise<IndexRow[]>
      : Promise.resolve([] as IndexRow[]),
    queryAsOf(this.ds, projectId),
  ]);

  const briefs = new Map<string, CommitBrief>();
  for (const row of rows) {
    briefs.set(row.path, {
      revision: row.revision,
      author: row.author ?? '',
      date: new Date(row.commit_date).toISOString(),
      message: row.message ?? '',
    });
  }

  const dirLastCommits: Record<string, CommitBrief> = {};
  for (const dir of dirs) {
    const brief = briefs.get(entryPath(dir));
    if (brief) dirLastCommits[dir] = brief;
  }

  return {
    dirs,
    files: files.map((f) => ({
      ...f,
      lastCommit: briefs.get(entryPath(f.name)) ?? null,
    })),
    dirLastCommits,
    asOf,
  };
}
```

**任务 5 · Step 4: 运行测试确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/api/src/browse/browse.service.spec.ts
```

预期：全 PASS。

**任务 5 · Step 5: 提交本任务**

```bash
git add apps/api/src/browse/browse.service.ts apps/api/src/browse/browse.service.spec.ts
git commit -m "feat(api): expose last commit info in tree response"
```

**完成标准：**
- 响应形状与 Design §6.1 一致，`dirs` 仍为 `string[]`。
- 每个目录固定 1 次索引查询 + 1 次 `asOf` 查询，无 N+1、无 SVN 调用。
- 索引缺失、join 缺失、空目录、`asOf=null`、200 字符截断、ISO 时间均有断言。
- 既有 `tree()` 的路径安全与文件大小行为不变。

---

## 任务 6：更新 web 类型 `CommitBrief` / `TreeResp`

**对应 tasks.md：** 3.2
**设计依据：** Design Doc §6.1

**文件：**
- 修改：`apps/web/src/api.ts`
- 新建：`apps/web/src/api-tree-types.spec.ts`

**接口：**
- 产出：`CommitBrief`、扩展后的 `TreeResp`；`ProjectFileTree` 与 `BrowseView` 的既有调用点继续通过类型检查。

**关键实现点：**
- `TreeResp.dirs` 保持 `string[]`。
- `files[]` 追加 `lastCommit: CommitBrief | null`。
- 新增 `dirLastCommits: Record<string, CommitBrief>` 与 `asOf: string | null`。
- 不新增运行时请求函数。

- [x] **任务 6 · Step 1: 先写失败测试** <!-- comet-task:4239adc2-cb85-45c5-8103-f3d60f42163d -->

```ts
// apps/web/src/api-tree-types.spec.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('web /tree 类型契约', () => {
  const src = readFileSync(join(__dirname, 'api.ts'), 'utf8');

  it('CommitBrief 四字段', () => {
    expect(src).toMatch(/export interface CommitBrief \{ revision: number; author: string; date: string; message: string \}/);
  });

  it('TreeResp 纯增量：dirs 不变，files 带 lastCommit，新增 dirLastCommits/asOf', () => {
    expect(src).toMatch(/dirs: string\[\]/);
    expect(src).toMatch(/lastCommit: CommitBrief \| null/);
    expect(src).toMatch(/dirLastCommits: Record<string, CommitBrief>/);
    expect(src).toMatch(/asOf: string \| null/);
  });
});
```

**任务 6 · Step 2: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/api-tree-types.spec.ts
```

预期：FAIL，`CommitBrief` 不存在。

**任务 6 · Step 3: 写最小实现**

把 `apps/web/src/api.ts` 第 20 行替换为：

```ts
export interface CommitBrief { revision: number; author: string; date: string; message: string }
export interface TreeResp {
  dirs: string[];
  files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
  dirLastCommits: Record<string, CommitBrief>;
  asOf: string | null;
}
```

**任务 6 · Step 4: 运行测试与类型检查确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/api-tree-types.spec.ts
pnpm --filter @kb/web build
```

预期：单测 PASS，`vue-tsc --noEmit` 与 vite build 退出码 0。

**任务 6 · Step 5: 提交本任务**

```bash
git add apps/web/src/api.ts apps/web/src/api-tree-types.spec.ts
git commit -m "feat(web): add tree last-commit response types"
```

**完成标准：**
- 类型与 Design §6.1 逐字一致。
- 既有 `ProjectFileTree` / `BrowseView` 调用点无需改字段即可通过 `vue-tsc`。
- `pnpm --filter @kb/web build` 通过。

---

## 任务 7：新增纯展示 `DirectoryTable.vue`

**对应 tasks.md：** 4.1
**设计依据：** Design Doc §7.1

**文件：**
- 新建：`apps/web/src/components/DirectoryTable.vue`
- 新建：`apps/web/src/components/directory-table.spec.ts`

**接口：**
- 产出：
  ```ts
  export interface DirectoryEntry {
    name: string;
    kind: 'dir' | 'file';
    size?: number;
    lastCommit: CommitBrief | null;
  }
  ```
- props：`entries: DirectoryEntry[]`、`loading?: boolean`。
- emits：`openDir(name: string)`、`openFile(name: string)`、`openCommit(revision: number)`。

**关键实现点：**
- 三列：名称 / 最后提交 / 时间；目录在前、文件在后的顺序由调用方保证。
- 最后提交列：`r{revision} · {message 首行}`；无提交显示 `—` 且不可点击。
- 名称列点击：目录 emit `openDir`，文件 emit `openFile`；提交信息列点击 emit `openCommit`。
- 长日志单行省略并带 `title`。
- 窄屏（`max-width: 640px`）隐藏时间列，保留名称与提交信息。
- 组件不 import `api`、不取数、不使用路由。
- 使用 `<script lang="ts">` 导出 `DirectoryEntry`（`<script setup>` 不能包含 ES module export，先例见 `ProjectFileTree.vue` 的 `TreeNode`）。

- [x] **任务 7 · Step 1: 先写失败测试** <!-- comet-task:7fa77476-48ff-49ad-b81a-40ab7b8f6deb -->

```ts
// apps/web/src/components/directory-table.spec.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('DirectoryTable 纯展示契约', () => {
  const src = readFileSync(join(__dirname, 'DirectoryTable.vue'), 'utf8');

  it('三列表头 + 名称/提交/时间', () => {
    expect(src).toMatch(/>名称</);
    expect(src).toMatch(/>最后提交</);
    expect(src).toMatch(/>时间</);
  });

  it('三个 emit 与 DirectoryEntry 形状', () => {
    expect(src).toMatch(/openDir: \[name: string\]/);
    expect(src).toMatch(/openFile: \[name: string\]/);
    expect(src).toMatch(/openCommit: \[revision: number\]/);
    expect(src).toMatch(/export interface DirectoryEntry \{[\s\S]*?kind: 'dir' \| 'file'[\s\S]*?\}/);
  });

  it('无提交显示 — 且不可点击', () => {
    expect(src).toMatch(/class="dt-none">—<\/span>/);
    expect(src).toMatch(/v-if="e\.lastCommit"/);
  });

  it('长日志单行省略并带 title', () => {
    expect(src).toMatch(/:title="e\.lastCommit\.message"/);
    expect(src).toMatch(/overflow: hidden/);
    expect(src).toMatch(/text-overflow: ellipsis/);
    expect(src).toMatch(/white-space: nowrap/);
  });

  it('窄屏隐藏时间列', () => {
    expect(src).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.dt-time \{ display: none; \}/);
  });

  it('组件不取数、不依赖路由', () => {
    expect(src).not.toMatch(/api\.|useRouter|useRoute/);
  });
});
```

**任务 7 · Step 2: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/components/directory-table.spec.ts
```

预期：FAIL，文件不存在（`readFileSync` 抛错）。

**任务 7 · Step 3: 写最小实现**

```vue
<!-- apps/web/src/components/DirectoryTable.vue -->
<template>
  <div class="directory-table">
    <div class="dt-head">
      <span class="dt-name">名称</span>
      <span class="dt-commit">最后提交</span>
      <span class="dt-time">时间</span>
    </div>
    <el-skeleton v-if="loading" :rows="4" animated />
    <ul v-else class="dt-list">
      <li v-for="e in entries" :key="`${e.kind}:${e.name}`" class="dt-row">
        <span class="dt-name dt-name-cell" @click="open(e)">
          <TreeIcon :kind="e.kind" />
          <span class="dt-name-text">{{ e.name }}</span>
          <span v-if="e.kind === 'file' && e.size !== undefined" class="dt-size">{{ e.size }} 字节</span>
        </span>

        <span class="dt-commit">
          <template v-if="e.lastCommit">
            <a class="dt-rev" @click="emitCommit(e)">r{{ e.lastCommit.revision }}</a>
            <template v-if="firstLine(e.lastCommit.message)">
              <span class="dt-dot">·</span>
              <a class="dt-msg" :title="e.lastCommit.message" @click="emitCommit(e)">{{ firstLine(e.lastCommit.message) }}</a>
            </template>
          </template>
          <span v-else class="dt-none">—</span>
        </span>

        <span class="dt-time">
          <span v-if="e.lastCommit" class="dt-time-text">{{ fmtDate(e.lastCommit.date) }}</span>
          <span v-else class="dt-none">—</span>
        </span>
      </li>
    </ul>
  </div>
</template>

<script lang="ts">
import type { CommitBrief } from '../api';

export interface DirectoryEntry {
  name: string;
  kind: 'dir' | 'file';
  size?: number;
  lastCommit: CommitBrief | null;
}
</script>

<script setup lang="ts">
import TreeIcon from './TreeIcon.vue';

defineProps<{ entries: DirectoryEntry[]; loading?: boolean }>();
const emit = defineEmits<{
  openDir: [name: string];
  openFile: [name: string];
  openCommit: [revision: number];
}>();

function open(e: DirectoryEntry): void {
  if (e.kind === 'dir') emit('openDir', e.name);
  else emit('openFile', e.name);
}

function emitCommit(e: DirectoryEntry): void {
  if (e.lastCommit) emit('openCommit', e.lastCommit.revision);
}

function firstLine(message: string): string {
  return message.split('\n')[0] ?? '';
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false });
}
</script>

<style scoped>
.directory-table { min-width: 0; }
.dt-head, .dt-row {
  display: flex; align-items: center; gap: 12px; padding: 6px 10px; min-width: 0;
}
.dt-head { border-bottom: 1px solid var(--kb-border); color: var(--kb-text-tertiary); font-size: 12px; }
.dt-list { list-style: none; margin: 0; padding: 0; }
.dt-row { border-radius: var(--kb-radius-sm); font-size: 14px; }
.dt-row:hover { background: var(--kb-bg-subtle); }
.dt-name { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 8px; }
.dt-name-cell { cursor: pointer; }
.dt-name-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dt-size { color: var(--kb-text-tertiary); font-size: 12px; flex: none; }
.dt-commit { flex: 1 1 45%; min-width: 0; display: flex; align-items: center; gap: 4px;
  color: var(--kb-text-secondary); font-size: 13px; }
.dt-rev { color: var(--kb-link); text-decoration: none; cursor: pointer; flex: none; }
.dt-msg { color: var(--kb-text-secondary); text-decoration: none; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; min-width: 0; cursor: pointer; }
.dt-rev:hover, .dt-msg:hover { text-decoration: underline; }
.dt-time { flex: none; width: 150px; text-align: right; color: var(--kb-text-tertiary); font-size: 12px; }
.dt-none { color: var(--kb-text-tertiary); }
@media (max-width: 640px) {
  .dt-time { display: none; }
  .dt-commit { flex-basis: auto; }
}
</style>
```

> `props` 在模板中直接使用 `entries` / `loading`，无需额外解构。

**任务 7 · Step 4: 运行测试确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/components/directory-table.spec.ts
pnpm --filter @kb/web build
```

预期：单测 PASS；组件尚未被页面引用时 `vue-tsc` 也通过。

**任务 7 · Step 5: 提交本任务**

```bash
git add apps/web/src/components/DirectoryTable.vue apps/web/src/components/directory-table.spec.ts
git commit -m "feat(web): add DirectoryTable presentation component"
```

**完成标准：**
- 三列结构、`—` 占位、三个 emit、长日志省略、窄屏隐藏时间均有断言。
- 组件不引用 `api`、不取数、不依赖路由。
- `pnpm --filter @kb/web build` 通过。

---

## 任务 8：代码浏览页目录分支接入 `DirectoryTable`

**对应 tasks.md：** 4.2
**设计依据：** Design Doc §7.2

**文件：**
- 修改：`apps/web/src/views/BrowseView.vue`
- 修改：`apps/web/src/views/project-browse-wiring.spec.ts`

**接口：**
- 消费：`DirectoryTable`、`DirectoryEntry`、任务 6 的 `TreeResp`。
- 产出：目录分支不再自绘 `.dir-list`；数据来自现有 `/tree`，不新增请求；`openCommit(rev)` 跳 `/diff/${productSlug}/${projectSlug}?rev=${rev}`。

**关键实现点：**
- 删除 `TreeIcon` 在浏览页目录列表中的使用与 `.dir-list/.dir-row/.dir-name` 样式。
- `dirEntries` 类型改为 `DirectoryEntry[]`；`loadDir` 用 `dirs` + `files` 组装，目录 `lastCommit: dirLastCommits?.[d] ?? null`，文件 `lastCommit: f.lastCommit ?? null`。
- `openEntry(name: string)` 继续用 `normalizeProjectPath` 拼完整路径；`openDir` / `openFile` 都转调它。
- `openCommit(revision)` 跳整修订 diff，不附加 `path`。
- 保留 `loadSeq` 竞态守卫（`loadDir` 仍为 2 处 `seq !== loadSeq` + 1 处 `seq === loadSeq`）、`dirErr`、`el-empty`、`dirLoading`。
- 骨架屏由 `DirectoryTable` 的 `loading` prop 承担；浏览页模板改为 `:loading="dirLoading"`。

- [x] **任务 8 · Step 1: 先更新既有源码断言并新增预期** <!-- comet-task:59814bfe-8743-4e22-8042-2877082b300a -->

在 `project-browse-wiring.spec.ts` 的「目录浏览视图」组：

1. 把 `const dirEntries = ref<TreeNode[]>(\[\])` 断言改为：
   ```ts
   expect(browseSrc).toMatch(/const dirEntries = ref<DirectoryEntry\[\]>\(\[\]\)/);
   ```
2. 删除 `dirBlock` 原有的 `expect(dirBlock).toMatch(/normalizeProjectPath\()/`（新映射不再调用它），改为断言新映射字段：
   ```ts
   expect(dirBlock).toMatch(/lastCommit: r\.data\.dirLastCommits\?\.\[d\] \?\? null/);
   expect(dirBlock).toMatch(/lastCommit: f\.lastCommit \?\? null/);
   ```
   同时删除同一用例中针对 `.dir-list` / `.dir-row` 的旧断言，避免与新模板冲突。
3. 把骨架屏断言改为：
   ```ts
   expect(browseSrc).toMatch(/<DirectoryTable[\s\S]*?:loading="dirLoading"/);
   expect(tableSrc).toMatch(/v-if="loading"/);
   ```
   并在该 `describe` 顶部增加：
   ```ts
   const tableSrc = readFileSync(join(__dirname, '..', 'components', 'DirectoryTable.vue'), 'utf8');
   ```
4. 把「目录视图渲染 .dir-list/.dir-row…」用例整体替换为：
   ```ts
   it('目录分支改用 DirectoryTable：三个 emit 接线，条目名称点击走 openEntry', () => {
     expect(browseSrc).toMatch(/<DirectoryTable/);
     expect(browseSrc).toMatch(/@open-dir="openDir"/);
     expect(browseSrc).toMatch(/@open-file="openFile"/);
     expect(browseSrc).toMatch(/@open-commit="openCommit"/);
     expect(browseSrc).toMatch(/function openEntry\(name: string\): void/);
     expect(browseSrc).toMatch(/function openDir\(name: string\): void/);
     expect(browseSrc).toMatch(/function openFile\(name: string\): void/);
     // 跳转口径：/browse/<product>/<project>/<name 规范化后的完整路径>
     const openEntryBlock = browseSrc.match(/function openEntry[\s\S]*?\n\}\n/)?.[0] ?? '';
     expect(openEntryBlock).toMatch(/router\.push/);
     expect(openEntryBlock).toMatch(/\/browse\//);
     expect(openEntryBlock).toMatch(/\$\{productSlug\(\)\}/);
     expect(openEntryBlock).toMatch(/\$\{projectSlug\(\)\}/);
     expect(openEntryBlock).toMatch(/normalizeProjectPath/);
   });
   ```
5. 在「目录浏览视图」组追加：
   ```ts
   it('点击提交信息跳整修订 diff，不附加 path', () => {
     const block = browseSrc.match(/function openCommit\(revision: number\): void \{[\s\S]*?\n\}/)?.[0] ?? '';
     expect(block).toMatch(/\/diff\/\$\{productSlug\(\)\}\/\$\{projectSlug\(\)\}/);
     expect(block).toMatch(/query: \{ rev: revision \}/);
     expect(block).not.toMatch(/query:\s*\{[^}]*path/);
   });
   ```

**任务 8 · Step 2: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/views/project-browse-wiring.spec.ts
```

预期：FAIL，`DirectoryEntry` / `DirectoryTable` / `openCommit` 尚不存在。

**任务 8 · Step 3: 写最小实现**

`BrowseView.vue` 模板目录分支替换为：

```html
<template v-else>
  <el-alert v-if="dirErr" :title="dirErr" type="warning" show-icon :closable="false" />
  <el-empty v-else-if="!dirLoading && !dirEntries.length" description="目录为空" />
  <DirectoryTable
    v-else
    :entries="dirEntries"
    :loading="dirLoading"
    @open-dir="openDir"
    @open-file="openFile"
    @open-commit="openCommit"
  />
</template>
```

脚本修改：

```ts
import DirectoryTable, { type DirectoryEntry } from '../components/DirectoryTable.vue';

const dirEntries = ref<DirectoryEntry[]>([]);
```

`loadDir` 的赋值改为：

```ts
dirEntries.value = [
  ...r.data.dirs.map((d): DirectoryEntry => ({
    name: d,
    kind: 'dir',
    lastCommit: r.data.dirLastCommits?.[d] ?? null,
  })),
  ...r.data.files.map((f): DirectoryEntry => ({
    name: f.name,
    kind: 'file',
    size: f.size,
    lastCommit: f.lastCommit ?? null,
  })),
];
```

点击处理替换：

```ts
/** 目录条目点击：按名称拼当前目录的相对路径，再交给路由分流 */
function openEntry(name: string): void {
  const base = routePath();
  const full = normalizeProjectPath(base ? `${base}/${name}` : name);
  void router.push({ path: `/browse/${productSlug()}/${projectSlug()}/${full}` });
}

function openDir(name: string): void {
  openEntry(name);
}

function openFile(name: string): void {
  openEntry(name);
}

/** 提交信息列：整修订 diff，不带 path 过滤 */
function openCommit(revision: number): void {
  void router.push({ path: `/diff/${productSlug()}/${projectSlug()}`, query: { rev: revision } });
}
```

删除样式 `.dir-list`、`.dir-row`、`.dir-name`，以及 `TreeIcon` import（浏览页文件/目录分流不再使用该图标；文件树组件内部仍使用）。

**任务 8 · Step 4: 运行测试与构建确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/views/project-browse-wiring.spec.ts
pnpm --filter @kb/web build
```

预期：`project-browse-wiring.spec.ts` 全 PASS，`vue-tsc` 通过。

**任务 8 · Step 5: 提交本任务**

```bash
git add apps/web/src/views/BrowseView.vue apps/web/src/views/project-browse-wiring.spec.ts
git commit -m "feat(web): use DirectoryTable in browse view"
```

**完成标准：**
- 浏览页目录分支使用 `DirectoryTable`，复用 `/tree` 响应，不新增请求。
- 目录/文件名称点击语义不变；版本号与日志点击跳整修订 diff。
- 既有竞态守卫、错误、空态、骨架屏行为保留。
- `pnpm --filter @kb/web build` 通过。

---

## 任务 9：项目详情页改为 `?path=` 驱动的平铺目录

**对应 tasks.md：** 4.3
**设计依据：** Design Doc §7.3

**文件：**
- 修改：`apps/web/src/views/ProjectDetailView.vue`
- 修改：`apps/web/src/views/project-browse-wiring.spec.ts`

**接口：**
- 消费：`DirectoryTable`、`DirectoryEntry`、`TreeResp`、`normalizeProjectPath`。
- 产出：主列「最新提交行 → 面包屑 → DirectoryTable」；`?path=` 维护当前目录；文件行跳 `/browse/...`；右侧「文件树导航」折叠卡默认收起、展开时挂载。

**关键实现点：**
- `currentPath = computed(() => normalizeProjectPath(String(route.query.path ?? '')))`。
- `crumbs` 逐段累计前缀；首段固定项目名，点击 `gotoCrumb('')` 回根目录；后续段点击跳对应前缀。
- `openDir(name)` 只更新 `query: { path: next }`，留在详情页；`openFile(name)` 跳 `/browse/<productSlug>/<slug>/<full>`。
- `loadDir()`：`path` 与 `lastSyncedRev` 都不变时直接返回；变化时请求 `/projects/:id/tree?path=...`；`dirSeq` 丢弃过期响应；加载中 `dirLoading`、失败 `dirErr`、空目录 `el-empty`。
- `refresh()` 末尾调用 `await loadDir()`；监听 `route.query.path` 与 `p.value?.lastSyncedRev` 触发 `loadDir`。
- 原 `.tree-box` 内的 `ProjectFileTree` 移到右栏 `kb-card tree-nav` 的 `el-collapse` 中，`v-if="treeNavOpen"` 展开后才挂载；`treeNavOpen` 由 `treeNavActive` 首次包含 `'tree'` 时置 true。
- 删除 `.tree-box` 样式；新增 `.crumbs/.crumb/.crumb-sep/.dir-box/.tree-nav`，均不得出现 `max-height` 或 `overflow`（滚动仍只由 `ProjectFileTree` 的 `.tree-scroll` 承担）。
- 保留最新提交行、管理卡、同步历史卡与 5s 轮询。

- [x] **任务 9 · Step 1: 先写失败测试** <!-- comet-task:73d224a9-d2f4-4948-a7ea-d8d5dc73e90f -->

在 `project-browse-wiring.spec.ts` 追加：

```ts
describe('项目详情页平铺目录与文件树导航', () => {
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');

  it('主列接入 DirectoryTable，当前目录由 ?path= 维护', () => {
    expect(detailSrc).toMatch(/<DirectoryTable/);
    expect(detailSrc).toMatch(/:entries="dirEntries"/);
    expect(detailSrc).toMatch(/:loading="dirLoading"/);
    expect(detailSrc).toMatch(/const currentPath = computed\(\(\) => normalizeProjectPath\(String\(route\.query\.path \?\? ''\)\)\)/);
  });

  it('面包屑首段项目名回根目录，后续段逐级可点', () => {
    expect(detailSrc).toMatch(/class="crumbs"/);
    expect(detailSrc).toMatch(/gotoCrumb\(''\)/);
    expect(detailSrc).toMatch(/v-for="c in crumbs"/);
    expect(detailSrc).toMatch(/@click="gotoCrumb\(c\.path\)"/);
  });

  it('目录行只改 ?path= 留在详情页；文件行跳 /browse', () => {
    const dirBlock = detailSrc.match(/function openDir[\s\S]*?\n\}/)?.[0] ?? '';
    expect(dirBlock).toMatch(/query: \{ path: next \}/);
    expect(dirBlock).not.toMatch(/\/browse\//);
    const fileBlock = detailSrc.match(/function openFile[\s\S]*?\n\}/)?.[0] ?? '';
    expect(fileBlock).toMatch(/\/browse\/\$\{p\.value!\.productSlug\}\/\$\{p\.value!\.slug\}\/\$\{full\}/);
  });

  it('path 或 lastSyncedRev 变化才重拉当前目录', () => {
    expect(detailSrc).toMatch(/watch\(\(\) => route\.query\.path, \(\) => void loadDir\(\)\)/);
    expect(detailSrc).toMatch(/watch\(\(\) => p\.value\?\.lastSyncedRev, \(\) => void loadDir\(\)\)/);
    expect(detailSrc).toMatch(/if \(path === loadedPath && rev === loadedRev\) return;/);
    expect(detailSrc).toMatch(/seq !== dirSeq/);
  });

  it('文件树导航在右栏折叠卡，默认收起、展开才挂载', () => {
    expect(detailSrc).toMatch(/<div class="kb-card tree-nav">/);
    expect(detailSrc).toMatch(/文件树导航/);
    expect(detailSrc).toMatch(/v-model="treeNavActive"/);
    expect(detailSrc).toMatch(/v-if="treeNavOpen"/);
    expect(detailSrc).toMatch(/<ProjectFileTree\b[^>]*:project-id="p\.id"/s);
  });
});
```

并把既有「共享文件树自带 80vh 内滚容器」用例中的 `.tree-box` 断言改为 `.tree-nav`：

```ts
const treeNavRule = detailSrc.match(/\.tree-nav \{[^}]*\}/s)?.[0] ?? '';
expect(treeNavRule).toMatch(/border:/);
expect(treeNavRule).toMatch(/border-radius:/);
expect(treeNavRule).toMatch(/padding:/);
expect(treeNavRule).not.toMatch(/max-height|overflow/);
```

**任务 9 · Step 2: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/views/project-browse-wiring.spec.ts
```

预期：FAIL，详情页无 `DirectoryTable` / `currentPath` / `tree-nav`。

**任务 9 · Step 3: 写最小实现**

模板主列：

```html
<div class="repo-main">
  <div class="kb-card repo-card">
    <div class="latest-commit">
      <!-- 既有 latest commit 行保持不变 -->
    </div>
    <div class="crumbs">
      <a class="crumb" @click="gotoCrumb('')">{{ p.name }}</a>
      <template v-for="c in crumbs" :key="c.path">
        <span class="crumb-sep">/</span>
        <a class="crumb" @click="gotoCrumb(c.path)">{{ c.name }}</a>
      </template>
    </div>
    <div class="dir-box">
      <el-alert v-if="dirErr" :title="dirErr" type="warning" show-icon :closable="false" />
      <el-empty v-else-if="!dirLoading && dirEntries.length === 0" description="目录为空" />
      <DirectoryTable
        v-else
        :entries="dirEntries"
        :loading="dirLoading"
        @open-dir="openDir"
        @open-file="openFile"
        @open-commit="openCommit"
      />
    </div>
  </div>
</div>
```

右栏顶部新增：

```html
<div class="kb-card tree-nav">
  <el-collapse v-model="treeNavActive">
    <el-collapse-item title="文件树导航" name="tree">
      <ProjectFileTree
        v-if="treeNavOpen"
        :project-id="p.id"
        :product-slug="p.productSlug"
        :project-slug="p.slug"
      />
    </el-collapse-item>
  </el-collapse>
</div>
```

脚本 import 增加：

```ts
import { useRoute, useRouter } from 'vue-router';
import DirectoryTable, { type DirectoryEntry } from '../components/DirectoryTable.vue';
import { normalizeProjectPath } from '../components/ProjectFileTree.vue';
import { api, /* ...既有 */ type TreeResp } from '../api';
```

状态与加载：

```ts
const router = useRouter();
const currentPath = computed(() => normalizeProjectPath(String(route.query.path ?? '')));
const crumbs = computed(() => {
  const parts = currentPath.value.split('/').filter(Boolean);
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
});

const dirEntries = ref<DirectoryEntry[]>([]);
const dirLoading = ref(false);
const dirErr = ref('');
let dirSeq = 0;
let loadedPath: string | null = null;
let loadedRev: number | null = null;

const treeNavActive = ref<string[]>([]);
const treeNavOpen = ref(false);
watch(treeNavActive, (v) => {
  if (v.includes('tree')) treeNavOpen.value = true;
});

async function loadDir(): Promise<void> {
  const path = currentPath.value;
  const rev = p.value?.lastSyncedRev ?? null;
  if (path === loadedPath && rev === loadedRev) return;
  loadedPath = path;
  loadedRev = rev;

  const seq = ++dirSeq;
  dirLoading.value = true;
  dirErr.value = '';
  try {
    const r = await api.get<TreeResp>(`/projects/${id}/tree`, { params: { path } });
    if (seq !== dirSeq) return;
    dirEntries.value = [
      ...r.data.dirs.map((d): DirectoryEntry => ({
        name: d, kind: 'dir', lastCommit: r.data.dirLastCommits?.[d] ?? null,
      })),
      ...r.data.files.map((f): DirectoryEntry => ({
        name: f.name, kind: 'file', size: f.size, lastCommit: f.lastCommit ?? null,
      })),
    ];
  } catch {
    if (seq !== dirSeq) return;
    dirEntries.value = [];
    dirErr.value = '目录加载失败';
  } finally {
    if (seq === dirSeq) dirLoading.value = false;
  }
}

watch(() => route.query.path, () => void loadDir());
watch(() => p.value?.lastSyncedRev, () => void loadDir());
```

在 `refresh()` 末尾（`latest.value = ...` 之后）加：

```ts
await loadDir();
```

导航函数：

```ts
function openDir(name: string): void {
  const next = normalizeProjectPath(currentPath.value ? `${currentPath.value}/${name}` : name);
  void router.push({ path: `/projects/${id}`, query: { path: next } });
}

function gotoCrumb(path: string): void {
  void router.push({ path: `/projects/${id}`, query: path ? { path } : {} });
}

function openFile(name: string): void {
  const full = normalizeProjectPath(currentPath.value ? `${currentPath.value}/${name}` : name);
  void router.push({ path: `/browse/${p.value!.productSlug}/${p.value!.slug}/${full}` });
}

function openCommit(revision: number): void {
  void router.push({ path: `/diff/${p.value!.productSlug}/${p.value!.slug}`, query: { rev: revision } });
}
```

样式：

```css
.crumbs { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; padding: 6px 12px;
  border-left: 1px solid var(--kb-border); border-right: 1px solid var(--kb-border);
  border-bottom: 1px solid var(--kb-border); font-size: 13px; }
.crumb { color: var(--kb-link); text-decoration: none; cursor: pointer; }
.crumb:hover { text-decoration: underline; }
.crumb-sep { color: var(--kb-text-tertiary); }
.dir-box { border-left: 1px solid var(--kb-border); border-right: 1px solid var(--kb-border);
  border-bottom: 1px solid var(--kb-border); border-radius: 0 0 var(--kb-radius-lg) var(--kb-radius-lg); padding: 8px; }
.tree-nav { border: 1px solid var(--kb-border); border-radius: var(--kb-radius-lg); padding: 8px; }
```

删除 `.tree-box` 及其注释。

**任务 9 · Step 4: 运行测试与构建确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/views/project-browse-wiring.spec.ts
pnpm --filter @kb/web build
```

预期：全 PASS，`vue-tsc` 通过。

**任务 9 · Step 5: 提交本任务**

```bash
git add apps/web/src/views/ProjectDetailView.vue apps/web/src/views/project-browse-wiring.spec.ts
git commit -m "feat(web): flat directory browsing on project detail"
```

**完成标准：**
- 默认根目录、`?path=` 直达子目录、面包屑返回上级、文件跳 `/browse/...` 均有断言。
- 目录行点击只改 `?path=`，不整页跳转。
- `lastSyncedRev` 变化才重拉；`path` 与 rev 不变时不重复请求。
- `ProjectFileTree` 在右栏折叠卡中默认收起、展开才挂载；无嵌套滚动。
- `pnpm --filter @kb/web build` 通过。

---

## 任务 10：统一提交信息点击口径（含时间列）

**对应 tasks.md：** 4.4
**设计依据：** Design Doc §7.4

**文件：**
- 修改：`apps/web/src/components/DirectoryTable.vue`
- 修改：`apps/web/src/components/directory-table.spec.ts`
- 修改：`apps/web/src/views/project-browse-wiring.spec.ts`

**接口：**
- 消费：任务 9 的 `openCommit`。
- 产出：版本号、日志首行、时间三处点击都 emit `openCommit(revision)`；两页都跳 `/diff/:productSlug/:projectSlug?rev=N`，不附加 `path`。

**关键实现点：**
- 时间列由纯文本改为可点击元素，点击调用同一个 `emitCommit(e)`。
- 时间无提交时仍是 `—`，不可点击。
- 两页的 `openCommit` 都只带 `rev`，不带 `path`；与 `HistoryView.goDiff` 的整修订模式一致（`diffQuery` 在无文件过滤时退化为 `{ rev }`）。

- [x] **任务 10 · Step 1: 先写失败测试** <!-- comet-task:6e10d757-4d87-4b0e-b99c-fdcc4979220d -->

在 `directory-table.spec.ts` 追加：

```ts
it('版本号、日志、时间三处点击都 emit 同一个 openCommit', () => {
  const count = Array.from(src.matchAll(/@click="emitCommit\(e\)"/g)).length;
  expect(count).toBe(3);
});
```

在 `project-browse-wiring.spec.ts` 追加：

```ts
describe('最后提交跳转口径统一', () => {
  const browseSrc = readFileSync(join(__dirname, 'BrowseView.vue'), 'utf8');
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');
  const historySrc = readFileSync(join(__dirname, 'HistoryView.vue'), 'utf8');

  it('两页 openCommit 都只带 rev，不带 path 过滤', () => {
    for (const src of [browseSrc, detailSrc]) {
      const block = src.match(/function openCommit\(revision: number\): void \{[\s\S]*?\n\}/)?.[0] ?? '';
      expect(block).toMatch(/\/diff\//);
      expect(block).toMatch(/query: \{ rev: revision \}/);
      expect(block).not.toMatch(/query:\s*\{[^}]*path/);
    }
  });

  it('与历史页 goDiff 同口径：整修订 diff（无文件过滤时 query 仅 rev）', () => {
    const goDiff = historySrc.match(/function goDiff[\s\S]*?\n\}/)?.[0] ?? '';
    expect(goDiff).toMatch(/path: `\/diff\/\$\{productSlug\.value\}\/\$\{projectSlug\.value\}`/);
    expect(goDiff).toMatch(/query: diffQuery\(\{ rev \}\)/);
  });
});
```

**任务 10 · Step 2: 运行测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/components/directory-table.spec.ts apps/web/src/views/project-browse-wiring.spec.ts
```

预期：FAIL，`emitCommit` 点击出现 2 次而非 3 次。

**任务 10 · Step 3: 写最小实现**

把时间列改为：

```html
<span class="dt-time">
  <a v-if="e.lastCommit" class="dt-time-text" @click="emitCommit(e)">{{ fmtDate(e.lastCommit.date) }}</a>
  <span v-else class="dt-none">—</span>
</span>
```

并给 `.dt-time-text` 补可点击样式：

```css
.dt-time-text { color: var(--kb-text-tertiary); text-decoration: none; cursor: pointer; }
.dt-time-text:hover { color: var(--kb-link); text-decoration: underline; }
```

**任务 10 · Step 4: 运行测试确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm exec vitest run apps/web/src/components/directory-table.spec.ts apps/web/src/views/project-browse-wiring.spec.ts
pnpm --filter @kb/web build
```

预期：全 PASS，构建通过。

**任务 10 · Step 5: 提交本任务**

```bash
git add apps/web/src/components/DirectoryTable.vue \
  apps/web/src/components/directory-table.spec.ts \
  apps/web/src/views/project-browse-wiring.spec.ts
git commit -m "feat(web): unify commit-jump behavior for directory rows"
```

**完成标准：**
- 版本号、日志首行、时间三处都跳整修订 diff，且不附加 `path`。
- 无提交时时间列仍为不可点击的 `—`。
- 两页与 `HistoryView.goDiff` 的口径断言通过。

---

## 任务 11：集成测试（worker 索引/回填 + api `/tree`）

**对应 tasks.md：** 5.1
**设计依据：** Design Doc §9.3

**文件：**
- 修改：`apps/worker/test/sync-pipeline.int.spec.ts`
- 修改：`apps/api/test/browse.int.spec.ts`

**关键实现点：**
- worker 集成沿用现有临时 `svnadmin` 仓库与 `it-anon` 项目；真实跑两轮同步后断言 `file_last_commits` 行。
- 回填集成构造「最大 revision 行缺口」：删除 `revision = max(commits.revision)` 的索引行，使 `max(file_last_commits.revision) < max(commits.revision)`，确保 Design §5.1 的缺口判定能命中；不要只删更早 revision 的行（该判定只比较最大 revision）。
- 回填重复执行两次，断言索引状态不变、审计行含 `phase:'file-revisions-backfill'` 与 `scanned/written`。
- api 集成在 `beforeAll` 为 `it-browse-fixture` 种 `commits`、`file_last_commits`、`sync_events(kind='svn',status='ok')`；断言 `/tree` 的 `lastCommit` / `dirLastCommits` / `asOf`，并确认缺失行为 `null`、`dirs` 仍为字符串数组。
- 不新增真实 `products/` 夹具；只使用测试自身创建的临时目录与既有 `products/it-products` 工作副本。

- [x] **任务 11 · Step 1: 先加 worker 集成断言（Red）** <!-- comet-task:738c13dc-9cf1-416e-ae60-f9a032b7d9a8 -->

在 `sync-pipeline.int.spec.ts` 顶部增加：

```ts
import { runFileLastCommitBackfill } from '../src/sync/file-last-commit-backfill';
```

在「增量 update」用例之后追加：

```ts
const indexRows = async () => ds.query(
  `SELECT path, revision FROM file_last_commits WHERE project_id=$1 ORDER BY path`,
  [projectRow.id],
);

it('最后提交索引：写入文件与祖先目录，目录 revision 取子树最新', async () => {
  expect(await indexRows()).toEqual([
    { path: 'src', revision: 3 },
    { path: 'src/main.c', revision: 1 },
    { path: 'src/third.c', revision: 3 },
    { path: 'src/util.c', revision: 2 },
  ]);
});

it('存量回填：最大 revision 缺口可检出，补齐且重复执行幂等', async () => {
  // 删除最高 revision 的索引行，制造 Design §5.1 能检出的「部分行缺口」
  await ds.query(`DELETE FROM file_last_commits WHERE project_id=$1 AND revision=3`, [projectRow.id]);
  expect((await indexRows()).some((r: { revision: number }) => r.revision === 3)).toBe(false);

  const processor = processorWith();
  const run = () => runFileLastCommitBackfill(ds, processor);

  await run();
  const afterFirst = await indexRows();
  expect(afterFirst).toEqual([
    { path: 'src', revision: 3 },
    { path: 'src/main.c', revision: 1 },
    { path: 'src/third.c', revision: 3 },
    { path: 'src/util.c', revision: 2 },
  ]);

  await run();
  expect(await indexRows()).toEqual(afterFirst);

  const audit = await ds.query(
    `SELECT detail FROM sync_events
     WHERE project_id=$1 AND kind='svn' AND status='info'
       AND detail->>'phase'='file-revisions-backfill'
     ORDER BY id DESC LIMIT 1`,
    [projectRow.id],
  );
  expect(audit[0].detail).toMatchObject({ phase: 'file-revisions-backfill', scanned: 3 });
  expect(audit[0].detail.written).toBeGreaterThan(0);
});
```

**任务 11 · Step 2: 先加 api 集成种子与断言（Red）**

在 `apps/api/test/browse.int.spec.ts` 的 `beforeAll` 中，`fixturePid` 取到之后追加：

```ts
await ds.query(
  `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
   VALUES ($1, 1, 'alice', '2026-10-01T10:00:00Z', $2, $3),
          ($1, 2, 'bob',   '2026-10-02T10:00:00Z', 'dir change', $4)`,
  [fixturePid, 'first line\nsecond line', JSON.stringify(['/x/hello.c']), JSON.stringify(['/x/sub'])],
);
await ds.query(
  `INSERT INTO file_last_commits (project_id, path, revision)
   VALUES ($1, 'hello.c', 1), ($1, 'sub', 2), ($1, 'sub/nested.c', 2)`,
  [fixturePid],
);
await ds.query(
  `INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1, 'svn', 'ok', '{}')`,
  [fixturePid],
);
```

在「tree：根层只回直接子项…」用例之后追加：

> **补一条「服务端 message 截断到 200 字符」的**值级**断言**（Task 5 审查 I-2 遗留）：
> 单测层只断言了 SQL 文本含 `LEFT(c.message, 200)`，**没有值级断言**守着这个契约——
> 将来有人把 SQL 改成 `c.message`，单测仍全绿，但前端会拿到 20000 字符塞进 `title` 与 DOM。
> 截断发生在 **SQL 层**（PG 的 `LEFT`），单测的 mock 层测不到 → **必须放在本集成任务里**：
> 种一条长度 300 的 `commits.message`，断言 `/tree` 返回的 `lastCommit.message.length === 200`。

```ts
it('tree：返回 lastCommit / dirLastCommits / asOf，未版本化文件为 null', async () => {
  const r = await request(app.getHttpServer())
    .get(`/projects/${fixturePid}/tree`)
    .set('Cookie', cookie);

  expect(r.status).toBe(200);
  expect(r.body.dirs).toEqual(['sub']);
  expect(typeof r.body.dirs[0]).toBe('string');

  const byName = Object.fromEntries(
    (r.body.files as Array<{ name: string; lastCommit: unknown }>).map((f) => [f.name, f.lastCommit]),
  );
  expect(byName['hello.c']).toMatchObject({
    revision: 1,
    author: 'alice',
    date: '2026-10-01T10:00:00.000Z',
    message: 'first line\nsecond line',
  });
  expect(byName['big.txt']).toBeNull();
  expect(r.body.dirLastCommits.sub).toMatchObject({
    revision: 2,
    author: 'bob',
    date: '2026-10-02T10:00:00.000Z',
    message: 'dir change',
  });
  expect(typeof r.body.asOf).toBe('string');
  expect(Number.isNaN(Date.parse(r.body.asOf))).toBe(false);
});
```

**任务 11 · Step 3: 运行定向集成测试确认 Red**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
KB_IT=1 pnpm exec vitest run apps/worker/test/sync-pipeline.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/api/test/browse.int.spec.ts --no-file-parallelism
```

预期：worker 用例 FAIL（索引行缺失）；api 用例 FAIL（响应无新字段）。

**任务 11 · Step 4: 实现已由任务 1–10 完成，无需新增生产代码**

本任务只补测试。若断言失败，按失败点回到对应任务修正实现，不在集成测试里绕过。

**任务 11 · Step 5: 运行定向集成测试确认 Green**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
KB_IT=1 pnpm exec vitest run apps/worker/test/sync-pipeline.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/api/test/browse.int.spec.ts --no-file-parallelism
```

预期：两个文件全 PASS。

**任务 11 · Step 6: 运行完整集成套件**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
KB_IT=1 pnpm test:int
```

预期：全 PASS，退出码 0。

**任务 11 · Step 7: 提交本任务**

```bash
git add apps/worker/test/sync-pipeline.int.spec.ts apps/api/test/browse.int.spec.ts
git commit -m "test: cover file last commit index and tree response"
```

**完成标准：**
- worker 集成证明同步写入文件与祖先目录，目录 revision 取子树最新。
- 构造最大 revision 缺口后回填补齐，重复执行结果不变，审计 `scanned/written` 存在。
- api 集成证明 `/tree` 返回 `lastCommit` / `dirLastCommits` / `asOf`，缺失为 `null`，`dirs` 仍为字符串数组。
- `KB_IT=1 pnpm test:int` 全通过。

---

## 任务 12：全量单测与 web 构建

**对应 tasks.md：** 5.2
**设计依据：** Design Doc §9.4

**文件：**
- 无源码改动；记录命令输出与退出码。

**关键实现点：**
- 先跑全量单测，再跑 web 构建；任一步失败都不得进入任务 13。
- 若失败，先判断是否本 change 引入；既有基线失败需在验证报告中单独记录（不得修改无关测试来“变绿”）。

- [x] **任务 12 · Step 1: 运行全量单测** <!-- comet-task:78ac1fc3-09ef-4f8c-94ee-286d28856253 -->

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm test:unit
```

预期：所有非 `*.int.spec.ts` 用例 PASS，退出码 0。

**任务 12 · Step 2: 运行 web 构建（含 `vue-tsc --noEmit`）**

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm --filter @kb/web build
```

预期：`vue-tsc` 无错误，vite build 成功，退出码 0。

**任务 12 · Step 3: 记录结果**

在任务 13 的验证报告中写入：
- 两条命令的完整命令、退出码、通过用例数/构建产物路径。
- 若存在既有基线失败，列出失败用例与「与本 change 无关」的证据（例如在 base-ref 上同样失败）。

**完成标准：**
- `pnpm test:unit` 退出码 0。
- `pnpm --filter @kb/web build` 退出码 0。
- 结果已记录，可供归档验证报告引用。

---

## 任务 13：验证报告记录部署/回滚顺序

**对应 tasks.md：** Workflow follow-up
**设计依据：** Design Doc §10

**文件：**
- 新建：`docs/superpowers/reports/2026-10-21-browse-file-last-commit-verify.md`

**关键实现点：**
- 报告包含：验证环境（Node v24、命令）、任务 11/12 的真实结果、变更文件清单。
- 明确部署顺序：① 迁移 `1760000000015-FileLastCommits`；② 部署 worker（启动异步回填）；③ 部署 api + web。
- 明确回滚顺序：先回滚 api/web（旧代码忽略新表），再回滚 worker；表可以保留，不影响旧代码；**不要先删表再回滚服务**。
- 记录监控项：回填审计 `phase:'file-revisions-backfill'` 的 `scanned/written`、索引失败审计 `phase:'file-revisions-index'`、worker 日志。
- 记录已知限制：缺口判定只比较最大 revision，不含最大 revision 的旧行缺口不会触发回填（详见「实现前需确认」第 3 条）。
- 归档按 `/comet-archive` 流程执行；归档前完成最终确认。

- [x] **任务 13 · Step 1: 写验证报告** <!-- comet-task:e48770d8-9af8-45e7-b951-245ebf3a9178 -->

```markdown
# browse-file-last-commit 验证报告

## 环境与命令
- Node：v24.18.0（PATH 前置 ...）
- `pnpm test:unit`：<退出码 / 通过数>
- `pnpm --filter @kb/web build`：<退出码 / 产物>
- `KB_IT=1 pnpm test:int`：<退出码 / 通过数>

## 部署顺序
1. `pnpm migrate` 执行 `1760000000015-FileLastCommits`
2. 部署 worker（启动后异步回填，不阻塞队列）
3. 部署 api + web

## 回滚顺序
1. 回滚 api + web（旧代码忽略 `file_last_commits`）
2. 回滚 worker
3. 表可保留；不要先删表再回滚服务

## 监控
- `sync_events`：`kind='svn' AND detail->>'phase'='file-revisions-backfill'`（scanned/written）
- `sync_events`：`kind='svn' AND status='error' AND detail->>'phase'='file-revisions-index'`
- worker 日志中的回填失败与索引写入失败

## 已知限制
- 缺口判定只比较 `max(revision)`；若缺失行不含项目最大 revision，本次启动不会触发回填。
```

**任务 13 · Step 2: 自检报告与 tasks.md 对应关系**

确认报告覆盖：迁移、worker 写入、worker 回填、api 读路径、web 两页、集成测试、全量单测、构建、部署、回滚、监控。不要修改 `tasks.md` 的勾选状态；勾选由执行阶段负责。

**任务 13 · Step 3: 提交本任务**

```bash
git add docs/superpowers/reports/2026-10-21-browse-file-last-commit-verify.md
git commit -m "docs: record browse file last commit verification and rollout"
```

**完成标准：**
- 报告存在，包含真实命令结果（不是占位符）。
- 部署顺序与回滚顺序逐字可执行，且明确「表可保留、不要先删表」。
- 监控项与 Design §10 一致。

---

## 实现前需确认

以下为计划编制时发现的**文档与实现差异/未明确点**。计划没有自行改设计；执行前请确认：

1. **包名笔误：已修正。** tasks.md 3.1、design.md D4、brainstorm-summary.md 原写作 `@kb/core` 的 `queryAsOf`，仓库实际包是 `packages/kb-core`（`@kb/kb-core`，见 `apps/api/src/history/history.service.ts` 的 import）。已按实际包名修正三处文档；本计划统一使用 `@kb/kb-core`，不新增别名。

2. **回填取 `Repository Root` 的凭据来源未指定。** Design §5.2 要求每个欠回填项目做一次 `svn info`，但没有说明带凭据项目如何解密。本计划在 `SvnSyncProcessor` 上新增公开 `repositoryRootOf(project)`，复用私有 `resolveAuth`（会按既有语义写一条 `cred` 解密审计）。若不允许回填触发凭据解密审计，可退化为回填全部使用 `toProjectRelativePath`（不取 `Repository Root`），但项目子目录边界会变宽。请确认采用哪种。

3. **缺口判定无法发现「不含最大 revision 的旧行缺口」。** Design §5.1 写「零行与『部分行缺口』都会命中」，但实际 SQL 只比较 `max(revision)`：若只删掉较早 revision 的某一行、而项目最大 revision 的索引行仍在，`f.max_rev < c.max_rev` 不成立，不会触发回填（Design §5.1 只明示了「最新 revision 的所有路径恰好被删除/改名」这一相邻风险）。本计划保留 Design 的查询，任务 11 的集成测试因此构造「删除最大 revision 行」的缺口。请确认接受该限制；若要求逐路径缺口检测，需要改设计（例如按 `commits.changed_files` 逐路径比对），本计划不擅自扩大范围。

---

## 自检

**Spec 覆盖：**
- 目录列表展示最后提交信息（文件行/目录行/`—`/长日志截断）→ 任务 5、7、8、9、11。
- 点击版本/日志/时间跳整修订 diff，名称保持原导航 → 任务 7、8、9、10。
- 缓存新鲜度（读路径不调 SVN、`asOf`、尚无同步数据为空）→ 任务 4、5、11。
- 项目详情页平铺目录、`?path=`、面包屑、文件树折叠卡、文件跳浏览页 → 任务 9。
- 数据模型/写入/回填/失败隔离/单调性 → 任务 1、2、3、4、11。
- 部署与回滚顺序 → 任务 13。

**占位符扫描：** 无 TBD/TODO/「稍后实现」；所有代码步骤给出可执行代码；所有测试步骤给出断言与命令。

**类型一致性：**
- `CommitBrief` 在 api 与 web 都是 `{ revision, author, date, message }`。
- `DirectoryEntry` 在 `DirectoryTable.vue` 导出，`BrowseView.vue` / `ProjectDetailView.vue` 从组件导入。
- `ProjectPathContext` 在任务 2 定义，任务 3/4 使用同一字段名 `svnUrl` / `repositoryRoot`。
- `upsertFileLastCommits(ds, projectId, revision, paths)` 在任务 2 定义，任务 3/4 使用同一签名。
- `runFileLastCommitBackfill(ds, resolver)` 在任务 4 定义，任务 4/11 使用同一签名。
