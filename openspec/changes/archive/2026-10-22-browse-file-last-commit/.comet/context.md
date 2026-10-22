# Comet Design Handoff

- Change: browse-file-last-commit
- Phase: design
- Mode: compact
- Context hash: 6f9c2e79fec32a3abb3b03cd6508036d025987f999cc0a8bab1d47c4f9408ff7

Generated-by: comet-handoff.sh
Task hash policy: task-content-v1. Read tasks.md for live completion; excerpts are design-time context.

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/browse-file-last-commit/proposal.md

- Source: openspec/changes/browse-file-last-commit/proposal.md
- Lines: 1-43
- SHA256: cbb8f5941b3ec0678a94e33766cba8d2a90f86a4f92113fb2f02aa0106747a00

```md
# Proposal

## Why

目录浏览目前只能看到文件名与大小，看不到「这个文件最后一次被谁、在哪个版本、什么时候改过」。用户需要像 GitHub 文件列表那样，在目录里直接判断最近改动；而每次请求都去跑 `svn log` 会在大型仓库上造成明显延迟，无法作为常规读路径。

## What Changes

- 新增物化索引表 `file_last_commits(project_id, path, revision)`，按项目相对路径记录每个文件与其祖先目录的最后提交修订号。
- 同步管道在写入 `commits` 的同时，把本批修订涉及的路径（归一到项目相对路径并展开祖先目录）批量 upsert 到索引表；写入带 `revision` 单调条件，乱序或重复执行不会回退。
- worker 新增可重入的存量回填任务：只扫描 `commits` 表重建索引，不访问 SVN；项目启动/同步时若发现索引缺失自动触发。
- `GET /projects/:id/tree` 响应纯增量扩展：`files[]` 增加 `lastCommit`，新增 `dirLastCommits` 与 `asOf`；旧客户端忽略新字段仍可工作。
- 新增共享前端组件 `DirectoryTable`（名称 / 最后提交 / 时间），代码浏览页目录视图与项目详情页主列统一接入；项目详情页由文件树主视图改为 GitHub 式平铺目录列表，原文件树移入右侧折叠卡，当前目录由 `?path=` 维护。
- 点击提交版本号、提交日志或时间，跳转整修订 diff（`/diff/:productSlug/:projectSlug?rev=N`），与历史页的跳转口径一致。

**非目标（明确不做）**：

- 不调用 `svn list -v` 或其他实时 SVN 查询来补全目录提交信息。
- 不提供手动刷新按钮；数据新鲜度跟随同步批次。
- 目录列表不做分页、不做作者头像/筛选。
- 阶段一不做删除/重命名后的陈旧索引行清理（读取时缺失即展示 `—`）。
- 不修改历史页、评审页、MCP 接口的既有行为。

**范围决策**：本需求是一个内聚能力（同一物化索引 + 同一展示语义 + 同一跳转口径），不拆分为多个 change；三处改动必须同批交付才能形成可验收的端到端行为。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `code-browse`: 新增「目录最后提交信息」能力——代码浏览页与项目详情页的目录列表展示每个文件/目录的最后提交版本、日志与时间，并可从版本/日志跳转整修订 diff；数据来自同步缓存并暴露 `asOf` 新鲜度。

## Impact

- **数据库**：新增表 `file_last_commits`（迁移位于 `packages/db/src/migrations/`），`project_id` 外键 `ON DELETE CASCADE`；无既有表结构变更。
- **worker**（`apps/worker`）：`svn-sync.processor.ts` 第 ④ 步在 `commits` upsert 后写索引；新增存量回填逻辑与启动检测。
- **API**（`apps/api`）：`BrowseService.tree` 增加一次索引查询并扩展响应；`BrowseController` 路径与鉴权不变。
- **web**（`apps/web`）：新增 `DirectoryTable.vue`；`BrowseView.vue` 目录视图替换列表渲染；`ProjectDetailView.vue` 主列改为平铺目录列表并维护 `?path=`；新增/更新对应源码断言测试。
- **兼容性**：`/tree` 为纯增量字段；迁移为新增表，不做回填阻塞；旧版 api/web 镜像与新数据库可混跑。
- **不涉及**：SVN 工作副本读写策略、凭据、权限模型、`products/` 数据区。

```

## openspec/changes/browse-file-last-commit/design.md

- Source: openspec/changes/browse-file-last-commit/design.md
- Lines: 1-126
- SHA256: 6a9263f5da4fd89c4c7671ce1189686681f8bba8b8b8ebef515ef2e92c2512de

[TRUNCATED]

```md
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

```

Full source: openspec/changes/browse-file-last-commit/design.md

## openspec/changes/browse-file-last-commit/tasks.md

- Source: openspec/changes/browse-file-last-commit/tasks.md
- Lines: 1-33
- SHA256: 2d7386922bfb1237618ccfcb4a008a567ebc1302c85d0fdd23c7fa6c8f21e469

```md
# Tasks

## 1. 数据层

- [ ] 1.1 新增迁移 `packages/db/src/migrations/1760000000015-FileLastCommits.ts`：建表 `file_last_commits(project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, path TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (project_id, path))`，`down` 删表；验证：`pnpm migrate` 在 dev 库执行成功，`down` 可干净删表，`pnpm --filter @kb/db build` 通过

## 2. worker：同步写入与存量回填

- [ ] 2.1 新增 `apps/worker/src/sync/file-last-commit.ts`：导出纯函数，把 `svn log` 的 `changedFiles` 归一为项目相对路径、丢弃空路径/项目外路径、展开祖先目录并去重；项目外过滤用 `Repository Root` 推导项目仓库相对路径（仅保留该前缀及其下路径），项目即仓库根或 `svn_url` 非 URL 时按项目相对处理，无法解析时回退 `toProjectRelativePath` 的既有语义；为 `packages/svn-client` 的 `SvnInfoResult` 增加可选 `repositoryRoot`（从 `svn info` 的 `Repository Root:` 行解析，纯增量）；单测覆盖仓库根项目、项目子目录、项目外兄弟路径、子树相对、根级文件、非 URL 形态、重复路径、空输入
- [ ] 2.2 在 `svn-sync.processor.ts` 第 ④ 步 `commits` upsert 后调用批量写入索引（`unnest` + `ON CONFLICT ... WHERE revision < EXCLUDED.revision`）；索引写入包独立 try/catch，失败写 `sync_events(kind='svn', status='error', detail={phase:'file-revisions-index', revision, message})` 且不 rethrow；单测断言 SQL 文本、参数、「同一 commit 只发一条语句」、乱序不回退，以及索引写入失败不阻断同步
- [ ] 2.3 在 `worker.service.ts` 启动流程加入异步存量回填：对每个项目比较 `max(file_last_commits.revision)` 与 `max(commits.revision)`，无索引行或前者落后才回填；按 `commits.id` 升序从 0 分页 1000/批，复用 2.2 的幂等写入，结束写 `sync_events(kind='svn', status='info', detail={phase:'file-revisions-backfill', scanned, written})`；单测断言缺口判定（零行与部分行）、分页游标、幂等重入与审计落点

## 3. API：`/tree` 增量字段

- [ ] 3.1 `BrowseService.tree` 扩展响应：`files[]` 增加 `lastCommit`，新增 `dirLastCommits` 与 `asOf`；用一次 `path = ANY($2)` 查询 join `commits`（`LEFT(message,200)`），`asOf` 复用 `@kb/core` 的 `queryAsOf`（最近一次 `svn/ok` 审计，与历史页同口径），不取 `max(commit_date)`；`dirs` 保持 `string[]`；单测覆盖命中、索引缺失、join 缺失、空目录、`asOf=null` 与 200 字符截断
- [ ] 3.2 更新 `apps/web/src/api.ts` 的 `TreeResp`/新增 `CommitBrief` 类型，并确认既有调用点类型检查通过；验证：`pnpm --filter @kb/web build` 的类型检查（`vue-tsc --noEmit`）通过

## 4. web：目录表格与两页接入

- [ ] 4.1 新增 `apps/web/src/components/DirectoryTable.vue`：纯展示组件，列为名称 / 最后提交 / 时间，过滤空值与截断长日志，emit `openDir`、`openFile`、`openCommit(revision)`；新增源码断言测试覆盖列结构、`—` 占位与三个 emit
- [ ] 4.2 `BrowseView.vue` 目录分支改用 `DirectoryTable`，复用现有 `/tree` 响应（不新增请求）；更新 `project-browse-wiring.spec.ts` 断言目录行渲染最后提交与点击版本/日志跳转目标
- [ ] 4.3 `ProjectDetailView.vue` 主列改为 GitHub 式平铺目录列表：`?path=` 维护当前目录、面包屑返回上级、文件行跳 `/browse/...`；原 `ProjectFileTree` 移入右侧可折叠「文件树导航」卡；`lastSyncedRev` 变化时刷新当前目录；源码断言覆盖上述行为
- [ ] 4.4 统一提交信息点击跳转：两页均跳 `/diff/:productSlug/:projectSlug?rev=N`（不带 path 过滤），断言与 `HistoryView.goDiff` 口径一致

## 5. 集成验证

- [ ] 5.1 在 `KB_IT=1` 集成测试中用临时 SVN 仓库跑完整链路：checkout/update → commits 写入 → 索引写入 → `/tree` 返回正确 `lastCommit`/`dirLastCommits`/`asOf`；再构造「部分行缺失」的缺口并重跑回填，断言补齐且重复执行结果不变（幂等）
- [ ] 5.2 运行 `pnpm test:unit` 与 `pnpm --filter @kb/web build`，记录全量通过输出与退出码

## Workflow follow-up

- 归档前在验证报告中记录迁移/回填的部署顺序（迁移 → worker → api/web）与回滚口径。
- 归档按 `/comet-archive` 流程执行，并在归档前完成最终确认。

```

## openspec/changes/browse-file-last-commit/.openspec.yaml

- Source: openspec/changes/browse-file-last-commit/.openspec.yaml
- Lines: 1-2
- SHA256: 30cfdee007123f96b2ab27ca107e406084602caf445d6b7cd2130ab329668ed3

```md
schema: spec-driven
created: 2026-10-21

```

## openspec/changes/browse-file-last-commit/specs/code-browse/spec.md

- Source: openspec/changes/browse-file-last-commit/specs/code-browse/spec.md
- Lines: 1-84
- SHA256: 9489276d1dacd2c5d108ed836224d8ed806ba91297a6152dc791c3be5279d901

[TRUNCATED]

```md
# Spec Delta

## ADDED Requirements

### Requirement: 目录列表展示最后提交信息

代码浏览页与项目详情页的目录列表 SHALL 为每个文件行展示最后提交版本号、提交日志与提交时间；目录行 SHALL 展示其子树内最后一次提交的相同信息。提交日志过长时 SHALL 截断展示且不破坏行布局。未纳入版本控制或尚无索引数据的条目 SHALL 以占位符 `—` 展示，MUST NOT 因缺少提交信息而报错或阻塞目录渲染。

#### Scenario: 子目录列出文件与目录的最后提交

- **WHEN** 用户打开任意非空目录
- **THEN** 每个文件行与目录行均显示最后提交版本号、日志与时间；目录在前、文件在后，顺序与既有目录视图一致

#### Scenario: 未版本化文件

- **WHEN** 目录中存在未被 SVN 跟踪的文件或索引尚未覆盖的条目
- **THEN** 该行的提交信息列显示 `—`，其余条目正常展示，目录不出现错误提示

#### Scenario: 提交日志过长

- **WHEN** 某条目最后提交的日志超过展示长度上限
- **THEN** 日志被截断展示，行高与列宽保持稳定，版本号与时间仍完整可见

### Requirement: 最后提交跳转整修订 diff

用户在目录列表中点击提交版本号、提交日志或提交时间时，系统 SHALL 跳转到该修订的整修订 diff 页面（`/diff/<productSlug>/<projectSlug>?rev=<revision>`），不附加单文件路径过滤。点击条目名称 SHALL 保持既有语义：目录进入下一级目录视图，文件进入文件视图。

#### Scenario: 点击版本号跳转

- **WHEN** 用户点击某文件行的最后提交版本号（如 `r1234`）
- **THEN** 页面打开该修订的整修订 diff，展示该版本全部变更文件

#### Scenario: 点击提交日志跳转

- **WHEN** 用户点击某目录行或文件行的提交日志文本
- **THEN** 跳转目标与点击版本号完全一致，均为该修订的整修订 diff

#### Scenario: 点击名称仍执行原有导航

- **WHEN** 用户点击条目名称而非提交信息列
- **THEN** 文件进入文件视图、目录进入下一级目录视图，不触发 diff 跳转

### Requirement: 最后提交信息的缓存新鲜度

目录列表的最后提交信息 SHALL 读取平台同步缓存，读取目录时 MUST NOT 实时调用 SVN。目录列表响应 SHALL 提供该批数据对应的同步时点（`asOf`），信息尚未同步时 SHALL 明确返回空值而不是伪造时间。新一轮同步成功后，新提交信息 SHALL 不晚于该轮同步完成后可见。

#### Scenario: 读取目录不触发 SVN

- **WHEN** 用户连续打开多个目录
- **THEN** 每个目录只读取平台缓存，响应时间不随 SVN 仓库规模增长，也不产生 SVN 查询

#### Scenario: 同步后出现新提交

- **WHEN** 某文件产生新提交且同步批次完成
- **THEN** 再次打开其所在目录时，该行展示新的版本号、日志与时间，`asOf` 随同步时点更新

#### Scenario: 尚无同步数据

- **WHEN** 项目刚导入、尚无任何同步完成时打开目录
- **THEN** 提交信息列展示 `—`，`asOf` 为空，目录内容仍正常可浏览

### Requirement: 项目详情页目录浏览

项目详情页主区域 SHALL 以平铺目录列表展示当前目录（默认项目根目录），并支持通过 URL 查询参数 `path` 进入子目录、通过面包屑返回上级。文件树导航 SHALL 作为独立可折叠区域保留，MUST NOT 与主列表形成嵌套滚动。点击文件行 SHALL 进入代码浏览页的对应文件视图。

#### Scenario: 默认展示根目录

- **WHEN** 用户进入项目详情页且 URL 未带 `path`
- **THEN** 主区域列出项目根目录的目录与文件，并显示各自最后提交信息

#### Scenario: 进入子目录与返回上级

- **WHEN** 用户点击平铺列表中的目录行，再点击面包屑中的上级目录
- **THEN** URL 的 `path` 先更新为该子目录、再回到上级目录，列表内容随之刷新，页面不发生整页跳转

#### Scenario: 直接访问带 path 的详情页

- **WHEN** 用户直接打开或刷新 `/projects/<id>?path=<子目录>`
- **THEN** 主区域展示该子目录内容，面包屑定位到对应层级，URL 不被重置为根目录


```

Full source: openspec/changes/browse-file-last-commit/specs/code-browse/spec.md
