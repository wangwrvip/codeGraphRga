---
comet_change: browse-file-last-commit
role: technical-design
canonical_spec: openspec
archived-with: 2026-10-22-browse-file-last-commit
status: final
---

# 目录最后提交信息：技术设计

## 1. 目标与范围

在代码浏览页与项目详情页的目录列表中，为每个文件行与目录行展示最后提交版本号、提交日志首行与提交时间，并支持点击版本/日志/时间跳转整修订 diff。

读取路径必须只查平台缓存，不触发 `svn log`；新鲜度跟随同步批次。本轮不引入目录分页、作者聚合、手动刷新或陈旧索引行清理。

需求与验收场景以 `openspec/changes/browse-file-last-commit/specs/code-browse/spec.md` 为准；本文只描述实现方案、边界与测试，不复制第二份需求 spec。

## 2. 现状与接入点

| 位置 | 现状 | 本设计如何使用 |
|---|---|---|
| `apps/api/src/browse/browse.service.ts` `tree()` | `readdir` + `stat`，返回 `dirs: string[]` 与 `files[{name,size}]` | 扩展响应，增加一次索引查询 |
| `apps/worker/src/sync/svn-sync.processor.ts` 第 ④ 步（L151–196） | 逐条 upsert `commits`，随后推进游标 | 在 `commits` 写入后追加索引 upsert |
| `packages/svn-client/src/client.ts` `info()` | 解析 `URL:` 与 `Revision:` | 增加可选 `repositoryRoot`，用于精确的项目边界判断 |
| `packages/shared/src/svn-path.ts` `toProjectRelativePath()` | 剥仓库根/项目段；不含项目段时原样返回 | 保留不动；worker 新函数在可判定时做更严格的边界过滤 |
| `packages/kb-core/src/history-core.ts` `queryAsOf()` | `sync_events` 最近一次 `svn/ok` 的 `created_at` | 直接复用为 `/tree` 的 `asOf` |
| `commits` 表 | `(project_id, revision)` 唯一约束 `ux_commits_project_rev`；`changed_files` 为 JSONB | 索引只存 revision，读时等值 join |
| `apps/worker/src/sync/worker.service.ts` | 消费 `QUEUE_SVN_SYNC`，`concurrency=1` | 启动后异步跑回填，不占队列 |

## 3. 数据模型

```sql
CREATE TABLE file_last_commits (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  path       TEXT    NOT NULL,          -- 项目相对路径，与 /tree、/file 同坐标系
  revision   INTEGER NOT NULL,
  PRIMARY KEY (project_id, path)
);
```

- 只存 `revision`。作者、时间、日志通过 `(project_id, revision)` join `commits`，命中 `ux_commits_project_rev` 的唯一索引。
- 不存 `message`，避免每个文件行复制一份提交日志。
- 主键 `(project_id, path)` 即目录查询索引：`WHERE project_id = $1 AND path = ANY($2::text[])`。
- 外键 `ON DELETE CASCADE`：项目删除后索引自动清理。
- 迁移文件：`packages/db/src/migrations/1760000000015-FileLastCommits.ts`，`up` 建表，`down` 删表；不修改既有表、不做阻塞式回填。

## 4. 写入路径

### 4.1 路径归一与项目边界

`svn log -v` 的 `changedFiles` 是仓库根锚定路径（通常带前导 `/`）。归一目标是与 `/tree`、`/file` 完全一致的项目相对路径。

新增纯函数（`apps/worker/src/sync/file-last-commit.ts`）：

```ts
export interface ProjectPathContext {
  svnUrl: string;
  repositoryRoot?: string;   // 来自同一次 svn info；缺失时不强行过滤
}

export function resolveProjectPath(ctx: ProjectPathContext, raw: string): string | null;
```

规则：

1. `normalize`：反斜杠转 `/`、折叠连续 `/`、去掉首尾 `/`。
2. 若 `svnUrl` 与 `repositoryRoot` 都能解析为 URL，且 `svnUrl` 的 path segments 以 `repositoryRoot` 的 path segments 为前缀：
   - `projectRepoPath = svnUrlSegs.slice(repoRootSegs.length).join('/')`；
   - `projectRepoPath === ''`（项目就是仓库根）→ 归一后的路径即项目相对路径；
   - 否则仅接受 `rel === projectRepoPath` 或 `rel.startsWith(projectRepoPath + '/')` 的路径；等于项目根时返回 `null`（根不建索引行），位于其下时返回去掉前缀的部分，其余返回 `null`（项目外路径丢弃）。
3. `repositoryRoot` 缺失、`svnUrl` 非 URL 或无法解析时，回退 `toProjectRelativePath(svnUrl, raw)` 的既有语义，不做丢弃。
4. 结果为空串、`.`、`..` 或含空 segment 时丢弃。

为什么用 `Repository Root`：仅凭 `svn_url` 最后一段无法区分「项目目录」与「仓库根目录」（例如 `http://host/svn/repo` 的最后一段是仓库名）。`svn info` 已经在本轮同步中调用，增加一个 `Repository Root:` 行解析即可精确判定，不增加 SVN 调用次数。

`SvnInfoResult` 的改动是纯增量：

```ts
export interface SvnInfoResult { url: string; revision: number; repositoryRoot?: string }
```

`client.ts` 的 `info()` 增加一行解析：

```ts
const rootLine = stdout.split('\n').find((l) => l.startsWith('Repository Root:'));
return { url, revision, repositoryRoot: rootLine?.slice('Repository Root:'.length).trim() || undefined };
```

### 4.2 祖先目录展开与去重

对每个项目相对路径 `a/b/c.c`：

```text
a
a/b
a/b/c.c
```

- 不生成根结点 `''`。
- 同一提交内用 `Set` 去重；目录行与文件行共用同一条 revision。
- 目录行的「最后提交」= 子树内最近一次变更，与 GitHub 一致。

### 4.3 批量 upsert

每个 commit 一条 SQL：

```sql
INSERT INTO file_last_commits (project_id, path, revision)
SELECT $1, p, $2 FROM unnest($3::text[]) AS p
ON CONFLICT (project_id, path) DO UPDATE
SET revision = EXCLUDED.revision
WHERE file_last_commits.revision < EXCLUDED.revision;
```

- `WHERE` 让写入与顺序无关：`svn log` 默认新→旧，重放、回填与实时同步交错也不会把 revision 写回旧值。
- 路径数组为空时跳过该语句。
- 与 `commits` 的 upsert 一样幂等，不需要额外事务。

### 4.4 失败隔离

索引写入不参与「同步是否成功」的判定：

```ts
try {
  await upsertFileLastCommits(this.ds, project.id, revision, paths);
} catch (e) {
  try {
    await writeAudit(this.ds, project.id, 'svn', 'error', {
      phase: 'file-revisions-index', revision, message: String(e).slice(0, 300),
    });
  } catch { /* 审计失败也不得覆盖原始异常 */ }
  logWarn('worker', `项目 ${project.id} 最后提交索引写入失败（不阻断同步）：${String(e).slice(0, 300)}`);
}
```

- 不 rethrow：`commits` 写入、游标推进与状态回写继续。
- `commits` 写入失败仍按既有语义让该轮同步失败并由 BullMQ 重试。
- 缺口由启动回填的 revision 缺口判定补齐。

### 4.5 复杂度与写放大

设单个提交变更 `P` 个文件、平均目录深度 `D`，写入行数约为 `P × (D + 1)`，通常为 `P` 的 2–4 倍。十万路径量级仍是小表；读取只有一次主键 `ANY` 查询。

## 5. 存量回填

### 5.1 缺口判定

```sql
SELECT p.id
FROM projects p
JOIN (SELECT project_id, max(revision) AS max_rev FROM commits GROUP BY project_id) c
  ON c.project_id = p.id
LEFT JOIN (SELECT project_id, max(revision) AS max_rev FROM file_last_commits GROUP BY project_id) f
  ON f.project_id = p.id
WHERE f.max_rev IS NULL OR f.max_rev < c.max_rev;
```

- 零行与「部分行缺口」都会命中；只比较最大 revision，不做逐路径 diff。
- 若最新 revision 的所有路径恰好被删除/改名，可能导致 max 相同而存在更早缺口；单调重扫仍会在下次触发时补齐，风险可接受。

### 5.2 扫描与幂等

- 对每个欠回填项目，按 `commits.id` 升序从 0 分页：

```sql
SELECT id, revision, changed_files
FROM commits
WHERE project_id = $1 AND id > $cursor
ORDER BY id
LIMIT 1000;
```

- 每批对 `changed_files` 做与 4.1–4.2 相同的归一、过滤、祖先展开与 upsert；已写入行由单调条件跳过。
- 单批失败记日志与审计后中止该项目本轮，下次启动重试；项目之间互不影响。
- 结束写审计：`kind='svn'`、`status='info'`、`detail={phase:'file-revisions-backfill', scanned, written}`；`detail` 只放计数，控制体积。
- 路径边界需要 `repositoryRoot`。回填不遍历 SVN 历史，但会对需要回填的项目做一次 `svn info` 取 `Repository Root`；失败时回退 `toProjectRelativePath` 并继续回填。这仍然是「每项目一次」而不是「每提交一次」。

### 5.3 执行方式与并发

- 在 `SyncWorkerService.onModuleInit` 中启动 `void this.backfillFileLastCommits(processor)`，不阻塞 Worker 就绪。
- 不额外入队：现有 `svn-sync` 队列 `concurrency=1`，回填 job 会与正常同步串行并阻塞同步；启动期异步循环更符合「不阻塞同步」的约束，且重启后幂等重扫等价于 job 重试。
- 回填与实时同步可能并发写同一项目：单调 upsert 保证最终值只增不减；读取方最多看到部分 `—`，不会看到错误数据。

## 6. 读路径：`GET /projects/:id/tree`

### 6.1 契约（纯增量）

```ts
interface CommitBrief {
  revision: number;
  author: string;
  date: string;      // ISO
  message: string;   // 服务端截到 200 字符
}

interface TreeResp {
  dirs: string[];                                            // 不变
  files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
  dirLastCommits: Record<string, CommitBrief>;               // 目录名 → 最后提交
  asOf: string | null;                                       // 最近一次 svn/ok 同步时间
}
```

- `dirs` 保持 `string[]`，旧前端 `dirs.map(d => ...)` 不受影响。
- 文件对象只追加字段，向后兼容。
- 新前端对旧 api：`lastCommit` / `dirLastCommits` / `asOf` 缺失时分别按 `null` / `{}` / `null` 处理。

### 6.2 查询

`tree(projectId, rel)` 在 `readdir` 后组装本目录全部条目路径（`rel ? `${rel}/${name}` : name`），一次查询：

```sql
SELECT f.path, f.revision, c.author, c.commit_date, LEFT(c.message, 200) AS message
FROM file_last_commits f
JOIN commits c ON c.project_id = f.project_id AND c.revision = f.revision
WHERE f.project_id = $1 AND f.path = ANY($2::text[]);
```

- join 不到 `commits` 的行不返回 → 对应条目 `null`，不报 500。
- `message` 为 `NULL` 时归一为空串；`commit_date` 统一转 ISO。
- 目录行从 `dirLastCommits[dirName]` 取；文件行从 `files[i].lastCommit` 取。
- `asOf` 调用 `queryAsOf(ds, projectId)`，与历史页同口径；无同步记录为 `null`。
- 目录为空或全部未版本化时仍返回正常结构，只是提交信息全为 `null`。

### 6.3 性能

- 每个目录固定 1 次索引查询 + 1 次 `asOf` 查询；不随仓库规模增长，无 N+1。
- `ANY($2::text[])` 的参数规模等于当前目录条目数；极端大目录由 Postgres 处理，后续如需可分页。
- 不新增缓存层；Postgres 主键查询足够。

## 7. 前端设计

### 7.1 `DirectoryTable.vue`（纯展示）

```ts
interface DirectoryEntry {
  name: string;
  kind: 'dir' | 'file';
  size?: number;
  lastCommit: CommitBrief | null;
}
```

- props：`entries: DirectoryEntry[]`、`loading?: boolean`。
- emits：`openDir(name)`、`openFile(name)`、`openCommit(revision: number)`。
- 列：名称 / 最后提交 / 时间。
- 最后提交列显示 `r{revision} · {message 首行}`；无提交显示 `—`，不可点击。
- 长日志单行省略并带 `title`；窄屏隐藏时间列，保留名称与提交信息。
- 组件不引用 `api`、不取数、不依赖路由。

### 7.2 代码浏览页 `BrowseView.vue`

- 目录分支的 `.dir-list` 替换为 `DirectoryTable`；数据来自现有 `/tree` 响应，不新增请求。
- 条目构造：`dirs.map(d => ({name:d, kind:'dir', lastCommit: dirLastCommits?.[d] ?? null}))` 与 `files.map(...)`。
- `openDir` / `openFile` 继续走现有 `openEntry`；`openCommit(rev)` 跳 `/diff/${productSlug}/${projectSlug}?rev=${rev}`。
- `.pane` 的滚动结构、面包屑、History 按钮不变。

### 7.3 项目详情页 `ProjectDetailView.vue`

- 主列结构：最新提交行（保留）→ 面包屑 → `DirectoryTable`。
- 当前目录由 `route.query.path` 维护，默认根目录；`?path=` 变化时重新请求 `/projects/:id/tree?path=...`。
- 目录行点击只更新 `?path=`，留在详情页；文件行点击跳 `/browse/<productSlug>/<projectSlug>/<path>`。
- 面包屑首段为项目名并跳回根目录，后续逐段可点。
- 原 `ProjectFileTree` 移入右侧「文件树导航」折叠卡，默认收起；展开时再挂载，避免额外请求。
- 详情页已有 5s 轮询：监听 `p.lastSyncedRev`，变化时重拉当前目录；`path` 不变且 `lastSyncedRev` 不变时不重复请求。
- 加载中骨架屏、失败 `el-alert`、空目录 `el-empty`，与浏览页一致。

### 7.4 跳转口径

两页统一：点击版本号、日志或时间 → 整修订 diff `/diff/:productSlug/:projectSlug?rev=N`，不附加 path 过滤；与 `HistoryView.goDiff` 一致。

## 8. 边界与失败矩阵

| 场景 | 行为 |
|---|---|
| 未版本化文件 / 索引未回填 | `lastCommit: null`，前端 `—`，不可点击 |
| `file_last_commits` 有行但 `commits` 缺失 | join 不到 → `null`，不报错 |
| 文件删除/改名 | 旧行不被当前目录命中；新路径正常 upsert |
| 同一提交先删后加 | 只 upsert，不删除；展示以工作副本现存路径为准 |
| 乱序重放 / 回填与同步交错 | `WHERE revision < EXCLUDED.revision` 不回退 |
| 索引写入失败 | 审计 + 日志，不阻断同步；回填自愈 |
| `commits` 写入失败 | 该轮同步失败并重试（既有语义） |
| `svn info` 无 `Repository Root` / 非 URL | 回退 `toProjectRelativePath`，不丢弃 |
| 项目外部兄弟路径 | `Repository Root` 可判定时丢弃；不可判定时回退既有语义 |
| 目录极大 | 一次 `ANY` 查询；日志截断 |
| 大小写差异 | SVN 路径与文件系统名不一致时可能显示 `—`，不阻塞 |
| 项目删除 | 外键级联清理索引 |
| 旧 api + 新 web | 新字段缺失时按空值处理 |
| 新 api + 旧 web | 旧前端忽略新增字段 |

## 9. 测试策略

### 9.1 worker 单测

- `file-last-commit.spec.ts`
  - 仓库根项目：`projectRepoPath=''`，所有路径保留。
  - 项目子目录：`trunk/proj/a.c` → `a.c`；`trunk/other/a.c` → `null`。
  - 子树相对、根级文件、重复路径、空输入、前导 `/`、反斜杠。
  - `repositoryRoot` 缺失/非 URL：回退既有语义。
  - 祖先展开：`a/b/c.c` → `a`、`a/b`、`a/b/c.c`，不含 `''`。
- `svn-client` info 解析：有/无 `Repository Root:` 行。
- `svn-sync.processor.spec.ts`
  - 断言 upsert SQL 文本与参数；同一 commit 只发一条索引语句。
  - 乱序 revision 不回退。
  - 索引语句抛错时 `process` 仍成功，审计写入 `phase:'file-revisions-index'`。
- 回填单测
  - 缺口判定 SQL（零行、落后、相等）。
  - `commits.id` 分页游标与 1000/批。
  - 重复执行结果不变；`svn info` 失败时仍完成回填。

### 9.2 API 单测

- `BrowseService.tree`：命中文件/目录、索引缺失、join 缺失、空目录、`asOf=null`、200 字符截断、ISO 时间格式。
- 响应形状断言：`dirs` 仍为 `string[]`。

### 9.3 集成

- `apps/worker/test/sync-pipeline.int.spec.ts`：临时 `svnadmin` 仓库跑同步，断言 `file_last_commits` 行与 revision；构造部分行缺口后重跑回填，断言补齐且幂等。
- `apps/api/test/browse.int.spec.ts`：真实 PG + 临时工作副本 + 种子索引行，断言 `/tree` 返回 `lastCommit`/`dirLastCommits`/`asOf`。

### 9.4 web

- 源码断言：`DirectoryTable` 列结构、`—` 占位、三个 emit；`BrowseView` 与 `ProjectDetailView` 接入；`ProjectDetailView` 的 `?path=`、面包屑、文件跳转；两页 `/diff?...rev=N`。
- `pnpm test:unit`
- `pnpm --filter @kb/web build`（含 `vue-tsc --noEmit`）

## 10. 上线与回滚

1. 执行迁移 `1760000000015-FileLastCommits`（additive，不锁存量表）。
2. 部署 worker：启动后异步回填欠索引项目。
3. 部署 api + web：目录页开始显示提交列。

回滚按逆序：先回滚 api/web（旧代码忽略新表），再回滚 worker；表可以保留，不影响旧代码。不要先删表再回滚服务。

监控：回填审计行（`scanned/written`）、索引失败审计（`phase:'file-revisions-index'`）、worker 日志。

## 11. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 写放大（路径 × 目录深度） | 只存 revision；十万路径量级仍为小表 |
| 回填耗时 | 1000/批、项目间串行、幂等可中止；不阻塞队列 |
| 回填与同步并发 | 单调 upsert，最终值只增不减 |
| 索引写入失败造成短滞后 | 审计 + 启动回填按 revision 缺口自愈 |
| 路径边界误判 | `Repository Root` 精确判定；缺失时回退既有函数 |
| 陈旧行 | 读路径只命中工作副本现存条目；首期不清理 |
| 大目录参数 | 单次 `ANY`；后续可加分页 |
| 大小写差异 | 精确匹配，缺失显示 `—` |

## 12. 与已确认设计的实现取舍

- **回填执行方式**：头脑风暴提到「按项目入队固定 jobId 的幂等任务」。实现改为 worker 启动后的异步循环，原因：现有 `svn-sync` 队列 `concurrency=1`，入队回填会与正常同步串行并阻塞同步；异步循环 + 幂等重扫同样满足「重启安全、可重试」。
- **路径边界**：在 `toProjectRelativePath` 之外增加 `Repository Root` 精确判定，解决「仅凭 URL 无法区分项目目录与仓库根」的歧义；共享函数本身不改，避免影响历史页/通知/评审。
- **回填的 SVN 访问**：不逐提交访问 SVN，只对需要回填的项目做一次 `svn info` 取 `Repository Root`；失败时回退既有归一继续回填。
- **失败隔离**：索引写入失败不阻断同步，与原第 3 节「失败使该轮同步失败」的现行表述不同，按已确认补强执行。

## 13. 任务映射

| 设计节 | tasks.md |
|---|---|
| 3 数据模型 | 1.1 |
| 4.1–4.3 写入 | 2.1、2.2 |
| 4.4 失败隔离 | 2.2 |
| 5 回填 | 2.3 |
| 6 读路径 | 3.1、3.2 |
| 7 前端 | 4.1–4.4 |
| 8–9 边界与测试 | 5.1、5.2 |
| 10 上线 | Workflow follow-up |
