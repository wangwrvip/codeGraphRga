# Design

## Context

当前目录浏览（`apps/api/src/browse/browse.service.ts` 的 `tree()`）只从工作副本 `readdir` + `stat` 取名称与大小；`commits` 表已经缓存了从 r1 起完整的 `svn log -v`（含 `changed_files`），但没有按路径的索引，无法在 O(目录项) 时间内回答「这个文件最后一次提交是哪个版本」。

现有坐标系统已在 `packages/shared/src/svn-path.ts` 固定：`changed_files` 是仓库根锚定路径，读侧一律用 `toProjectRelativePath(svnUrl, path)` 归一到项目相对路径。同步管道第 ④ 步（`apps/worker/src/sync/svn-sync.processor.ts`）逐条 upsert `commits`，是本设计唯一需要接入的写入点。

见 `proposal.md` 了解动机与范围。

## Goals / Non-Goals

**Goals:**

- 目录读取保持 O(目录项) 的数据库查询，不触发任何 SVN 调用。
- 索引写入与现有同步批次同生命周期，天然幂等、可乱序、可重放。
- `/tree` 契约纯增量，旧 api/web 镜像与新库可混跑。
- 两处目录浏览共用同一展示组件与同一跳转口径。

**Non-Goals:**

- 不追求「点击即最新」的强一致；新鲜度跟随同步批次。
- 不清理删除/重命名留下的陈旧索引行（读取路径不会命中不存在的文件）。
- 不提供目录分页、作者聚合、按时间排序等 GitHub 进阶能力。
- 不改变 `commits` 表的写入语义与历史页/评审页行为。

## Decisions

### D1：物化索引表，而不是实时 `svn log` 或 `commits` 反查

- **选择**：新增 `file_last_commits(project_id, path, revision)`，主键 `(project_id, path)`。
- **理由**：`commits.changed_files` 是 JSONB 数组且无 GIN 索引，按目录反查需要扫描整个项目的提交历史；`svn log` 每次请求的延迟随仓库规模增长且依赖网络。
- **备选**：① 每次 `/tree` 调 `svn log -v --limit`（被否决：延迟不可控）；② 给 `changed_files` 建 GIN 索引后 `unnest` 反查（被否决：每目录仍要扫全量历史，且无法直接得到「最新」）；③ 只缓存文件不缓存目录（被否决：目录行也要显示最后提交，见用户确认）。

### D2：同步管道内联写入，路径单调 upsert

在 `svn-sync.processor.ts` 第 ④ 步的 `commits` upsert 循环内，对每条提交：

1. 对 `e.changedFiles` 逐项归一为项目相对路径；
2. 过滤空串与项目外路径：用同一次 `svn info` 返回的 `Repository Root` 推导项目在仓库中的相对路径（`svn_url` 路径去掉仓库根路径），仅保留等于该前缀或位于其下的路径；项目本身即仓库根（相对路径为空）或 `svn_url` 非 URL 时按项目相对处理。`SvnInfoResult` 增加可选 `repositoryRoot` 字段（纯增量，不改既有字段），不修改 `toProjectRelativePath` 本身，避免影响历史页、通知与评审的既有归一；
3. 为每个路径展开祖先目录（`a/b/c.c` → `a`、`a/b`、`a/b/c.c`），不生成根结点 `''`；
4. 去重后单条批量 upsert：

```sql
INSERT INTO file_last_commits (project_id, path, revision)
SELECT $1, p, $2 FROM unnest($3::text[]) AS p
ON CONFLICT (project_id, path) DO UPDATE
SET revision = EXCLUDED.revision
WHERE file_last_commits.revision < EXCLUDED.revision;
```

- **理由**：`WHERE` 条件让写入与批次顺序无关，重放、乱序、重试都不会把 revision 回退；每个 commit 一条 SQL，避免 N 次 round-trip。
- **失败隔离**：索引写入包在独立 try/catch 中；失败只记审计（`kind='svn'`、`status='error'`、`detail={phase:'file-revisions-index', revision, message}`），不 rethrow、不阻断该轮 `commits` 写入与游标推进。缺口由启动回填按 revision 缺口自愈；`commits` 写入失败仍走既有语义使该轮同步失败并重试。
- **备选**：跨 commit 聚合成一条 `unnest(paths, revisions)` 再取 `max(revision)`（被否决：SQL 更复杂，收益在该批次规模下可忽略）。

### D3：存量回填只扫 `commits`

- **触发**：worker 启动后异步执行一次（`void this.backfillFileRevisions()`），不阻塞队列就绪；结束写审计 `kind='svn'`、`detail={phase:'file-revisions-backfill', scanned, written}`。
- **算法**：按 `id` 升序从 0 分页（`WHERE project_id=$1 AND id > $cursor ORDER BY id LIMIT 1000`），对每批提交复用 D2 的归一/展开/upsert；全部用同一幂等 SQL。
- **判定是否欠回填**：对每个项目比较 `max(file_last_commits.revision)` 与 `max(commits.revision)`；无索引行，或前者小于后者，即欠回填。部分行缺口同样能被发现。
- **理由**：不追加 SVN 网络开销；幂等使重复执行安全；即使上次回填中途被杀留下「部分行已写」的缺口，下次启动也会从头重扫并由单调条件跳过已写行。
- **备选**：单独 BullMQ 队列/任务（被否决：为一个启动期一次性任务引入新队列与 job 类型，收益不抵复杂度）。

### D4：`/tree` 响应纯增量扩展

```ts
interface CommitBrief { revision: number; author: string; date: string; message: string }

interface TreeResp {
  dirs: string[];                                            // 不变
  files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
  dirLastCommits: Record<string, CommitBrief>;               // 新增：子目录名 → 最后提交
  asOf: string | null;                                       // 新增：数据对应的同步时点
}
```

- **读取**：目录项路径集合（文件 + 子目录）一次 `ANY` 查询：

```sql
SELECT f.path, f.revision, c.author, c.commit_date, LEFT(c.message, 200) AS message
FROM file_last_commits f
JOIN commits c ON c.project_id = f.project_id AND c.revision = f.revision
WHERE f.project_id = $1 AND f.path = ANY($2::text[]);
```

- **`asOf`**：复用 `@kb/kb-core` 的 `queryAsOf(ds, projectId)`（`sync_events` 最近一次 `kind='svn' AND status='ok'` 的 `created_at`），与历史页同口径；无记录为 `null`。不新增列、不依赖 worker 时钟。
- **缺失语义**：索引无行或 join 不到 `commits` → `lastCommit: null`（前端展示 `—`）；不抛错。
- **理由**：`dirs` 保持 `string[]` 不改形状，避免旧前端把对象当字符串渲染；`dirLastCommits` 用映射避免破坏既有数组契约。

### D5：共享展示组件与两页接入

- 新增 `apps/web/src/components/DirectoryTable.vue`（纯展示）：props 为已归一化的目录条目（名称、是否目录、大小、`lastCommit`），列 = 名称 / 最后提交 / 时间；emit `openDir`、`openFile`、`openCommit(revision)`。
- `BrowseView.vue`：目录分支复用现有 `/tree` 响应，不新增请求；把 `.dir-list` 替换为 `DirectoryTable`。
- `ProjectDetailView.vue`：主列改为面包屑 + `DirectoryTable`，当前目录由查询参数 `?path=` 维护；文件点击跳 `/browse/...`；原 `ProjectFileTree` 移入右侧「文件树导航」折叠卡，按需挂载。
- **刷新**：项目详情页现有 5s 轮询继续；仅当 `lastSyncedRev` 变化时重取当前目录的 `/tree`，避免无意义请求。

### D6：跳转口径统一为整修订 diff

`openCommit(revision)` 统一 `router.push({ path: '/diff/<productSlug>/<projectSlug>', query: { rev } })`，与 `HistoryView.goDiff` 一致，不附加 `path` 过滤。

### D7：迁移与部署顺序

1. 迁移 `1760000000015-FileLastCommits`：建表 + 外键，无回填、无阻塞；
2. 部署 worker（启动回填）；
3. 部署 api + web。

旧 api/web 不认识新字段可忽略；新 api 在 worker 未回填完成时返回 `lastCommit: null`，表现为逐项 `—`，不报错。

## Risks / Trade-offs

- **回填耗时与锁压力** → 按 `id` 分批（1000/批），每批独立短事务；幂等可随时中止；日志记录进度与审计。判断条件看 revision 缺口，可能对「已有部分行」的项目触发一次全量重扫，代价可接受。
- **删除/重命名后的陈旧行** → 读取只针对当前工作副本真实存在的路径，陈旧行不会被展示；阶段一不清理，后续可加后台清理任务。
- **路径归一错误（仓库根/项目段）** → 复用已被历史页与通知链路验证的 `toProjectRelativePath`；worker 侧新增项目子树过滤，并为其写单测（仓库根锚定 / 项目相对 / 子树相对 / 项目外兄弟路径 / 非 URL）。
- **大目录查询参数过大** → 单目录条目数受工作副本实际规模约束；`ANY($2::text[])` 为单次查询，无 N+1；极端目录（数万项）由 Postgres 处理，后续如需可分页。
- **索引写入失败** → 独立 try/catch + 审计，不阻断 `commits` 写入与游标推进；缺口由下次启动回填的 revision 缺口判定自愈。`commits` 写入失败仍使该轮同步失败并重试（既有语义）。
- **目录行语义** → 目录的「最后提交」是子树内最新提交（GitHub 同款），不是该目录条目自身的提交；在组件上以同一列展示，文案不区分。

## Migration Plan

- 新增迁移，`up` 建表，`down` 删表；不修改既有表。
- 回填无独立开关，worker 启动自动执行；如需回滚，删表即可回到旧行为（api 查询需能容忍表不存在？否——回滚需同时回滚 api/worker 镜像，按部署顺序逆序）。
- 监控：回填结束审计行 + worker 日志中的 `scanned/written`。

## Open Questions

（无。影响规格、方案或任务拆分的未知项已在头脑风暴中确认。）
