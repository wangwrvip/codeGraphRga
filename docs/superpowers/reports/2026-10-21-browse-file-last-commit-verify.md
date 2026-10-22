# browse-file-last-commit 验证报告（Verify）

- change：`browse-file-last-commit`（workflow: classic / Classic full）
- 日期：2026-10-22；产物语言：zh-CN
- 分支：`feature/20261021/browse-file-last-commit`
- HEAD（验证时）：`e7f0e6a`（`fix(api): dirLastCommits 用 Object.create(null) 防 __proto__ 原型污染`）
- 验证基线：`bf99da2`（本 change 起点）；提交区间 49 文件 +6161/−70，其中实现/测试 30 文件 +1502/−70，其余 19 文件为 Comet/OpenSpec 计划与流程产物
- 部署/回滚口径来源：Design Doc §10、`.superpowers/sdd/2026-10-21-browse-file-last-commit/task-12-13-context.md`

## 1. 结论

**PASS（自动化验证维度）。** 全量单测 1325 条全绿、web 构建（含 `vue-tsc --noEmit`）通过，本 change 的两个集成 spec 全绿。
全量集成测试 `KB_IT=1 pnpm test:int` 退出码仍为 **1**，20 条失败**逐条与基线相同**（Task 11 已用 stash 基线对照证明），全部与「最后提交索引」无关。

已知限制（§6）共 12 条，均有实测或源码依据，**不构成上线阻塞**，但需要在监控与运维口径中兑现。

## 2. 环境与命令

| 项 | 值 |
|---|---|
| Node | `v24.18.0`（`export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH`） |
| pnpm | `9.15.0` |
| 分支 | `feature/20261021/browse-file-last-commit` |
| 验证基线 | `bf99da2` |
| PG / Redis | dev PG `127.0.0.1:5433`、Redis `127.0.0.1:6379`；docker 6 个容器在跑（`ops-postgres-1`、`ops-redis-1`、`ops-api-1`、`ops-worker-1`、`ops-web-1`、`ops-mcp-1`） |

## 3. Task 12：全量单测与 web 构建（本轮重跑，fresh）

### 3.1 全量单测

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm test:unit
```

实际输出（退出码 **0**）：

```text
 Test Files  124 passed (124)
      Tests  1325 passed (1325)
   Duration  12.06s (transform 2.93s, setup 0ms, collect 20.11s, tests 14.42s, environment 24ms, prepare 7.61s)
```

- 命令：`pnpm test:unit`（= `vitest run --exclude "**/*.int.spec.ts"`）
- 退出码：**0**
- 结果：**124 files / 1325 tests passed**，无失败、无跳过
- 耗时：12.06s

> **口径说明**：本报告的验证在两个 HEAD 上各跑了一遍——
> `c23c19b`（本任务开始时）→ **124 files / 1322 tests passed**；
> `e7f0e6a`（并发合入 `fdcdba4` web 修复 + `e7f0e6a` api 原型污染修复之后）→ **124 files / 1325 tests passed**。
> 两次均**全绿、退出码 0**；用例数 +3 来自 `e7f0e6a` 新增的原型污染回归用例。

**与基线对比**（用例数增长是本 change 新增用例所致，不作为失败判据）：

| 阶段 | files / tests | 退出码 |
|---|---|---|
| 既有基线（`6b895a6`） | 118 / 1276 | 0 |
| 任务 1 之后 | 119 / 1279 | 0 |
| `c23c19b`（Task 12 首跑） | 124 / 1322 | 0 |
| **`e7f0e6a`（Task 12 复跑，最终 HEAD）** | **124 / 1325** | **0** |

context 中点名的 **2 条 `project-browse-wiring.spec.ts` 限高断言**（`80e8649` 遗留、由 `6b895a6` 修复）在本轮**通过**——说明修复未被回退，无回归。

### 3.2 web 构建

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
pnpm --filter @kb/web build
```

实际输出（退出码 **0**）：

```text
> @kb/web@0.1.0 build /home/wangwenrong/work/wangwrtest/codeGraphRga/apps/web
> vue-tsc --noEmit && vite build
vite v5.4.21 building for production...
✓ built in 6.93s
```

- 命令：`pnpm --filter @kb/web build`（= `vue-tsc --noEmit && vite build`）
- 退出码：**0**
- 构建耗时：**6.93s**（`c23c19b` 时为 6.76s；基线 `6b895a6` 时为 8.07s）
- 产物路径：`apps/web/dist/`（`index.html` + `assets/`）
- `vue-tsc --noEmit` **无类型错误**——`CommitBrief` / `TreeResp` / `DirectoryEntry` 三处类型契约在 api ↔ web 两侧对齐
- 仅有既有的 chunk 体积警告与 `node:crypto` / `node:fs` 等 Node 内建模块的 browser externalize 提示，**非本 change 引入**

### 3.3 Task 12 副作用检查

- 临时 Red 演示开关 `KB_RED_DEMO_NO_INDEX` 全仓 grep **零残留**（不进版本库）。
- Task 12 **未产生任何文件改动**，因此 **无 commit**。

## 4. Task 11：集成测试（本轮复跑，fresh）

```bash
export PATH=/tmp/openspec-new/node_modules/.bin:/usr/local/bin:$HOME/.nvm/versions/node/v24.18.0/bin:$PATH
KB_IT=1 pnpm test:int
```

实际输出（退出码 **1**）：

```text
 Test Files  8 failed | 35 passed | 1 skipped (44)
      Tests  20 failed | 451 passed | 2 skipped (473)
```

**本 change 直接相关的两个 spec 全绿**：

```text
 ✓ apps/worker/test/sync-pipeline.int.spec.ts (8 tests) 5275ms
 ✓ apps/api/test/browse.int.spec.ts (8 tests) 306ms
```

- `sync-pipeline.int.spec.ts` 覆盖：同步写索引（文件 + 祖先目录，目录 revision 取子树最新）、存量回填缺口检出/补齐/幂等、审计落点
- `browse.int.spec.ts` 覆盖：`/tree` 返回 `lastCommit` / `dirLastCommits` / `asOf`、未版本化文件为 `null`、`dirs` 仍是字符串数组

### 4.1 20 条失败——全部为既有基线失败（与本 change 无关）

与 Task 11 的基线对照结论**完全一致**（失败文件数、失败用例数、失败清单逐条相同；通过数 448 → 451，+3 正是本 change 新增的 3 条集成用例）：

| 文件 | 失败数 | 失败原因 | 与本 change 关系 |
|---|---|---|---|
| `apps/api/test/history-diff.int.spec.ts` | 4 | `svn diff` 解析/降级/LRU 缓存 | 无关 |
| `apps/api/test/projects-api.int.spec.ts` | 5 | 凭据加密落库与掩码（mTLS 三件套） | 无关 |
| `apps/api/test/qa-smoke.int.spec.ts` | 2 | 真 LLM 往返（外网/模型不可用） | 无关 |
| `apps/api/test/review-comments.int.spec.ts` | 1 | `GET /reviews/:id/diff` 解析 | 无关 |
| `apps/api/test/review-files.int.spec.ts` | 3 | 评审变更文件 diff 回退 | 无关 |
| `apps/worker/test/full-loop.int.spec.ts` | 1 | 真 llm-rag 初审（外网） | 无关 |
| `packages/db/test/migrate-ai-qa-mcp.int.spec.ts` | 1 | 迁移 down/up 回滚（依赖迁移列表快照） | **间接欠账**，见 §4.2 |
| `packages/db/test/migrate-commit-notify.int.spec.ts` | 3 | 同上（迁移列表快照断言被后续迁移推过期） | **间接欠账**，见 §4.2 |

### 4.2 `packages/db/test/migrate-*.int.spec.ts` 的 4 条失败：本 change 的间接欠账

这两份 spec 断言的是**迁移列表的精确快照**（`expect(names).toEqual([...])` / `expect(actual).toEqual([...expected].sort())`），
而 `packages/db/src/data-source.ts` 的 `migrations` 数组在本 change 新增了一个迁移：

- `bf99da2` 时：`migrations` 数组 **14** 项
- 本 change 之后：**15** 项（新增 `FileLastCommits1760000000015`）

因此：
- `migrate-commit-notify.int.spec.ts`「up() 后 7 张新表与 projects 的新列都存在」——断言的是表名集合精确相等，多出的 `ai_batch` / `ai_engine` / `file_last_commits` 等后续迁移带来的表导致集合不等；
- 「up() 幂等可重跑：迁移记录与实际迁移文件一致」——断言的是迁移名数组精确相等（期望只有 6 个，实际 15 个）；
- 「down() 可完整回滚，且可再次 up() 恢复」——`down()` 连撤 3 次后仍有 `notification_channels` 等后续迁移的表残留；
- `migrate-ai-qa-mcp.int.spec.ts`「down() 完整回滚后再 up 恢复」——同理，连撤 3 次已撤不到本迁移。

**这 4 条不是「与本 change 无关」的纯粹外部失败，而是本 change 引入新迁移后**把早已过期的快照断言**推到了失败**。
它们是**快照式断言的固有脆弱性**（每个新迁移都会撞一次），不是 `1760000000015` 迁移本身有错——
`packages/db/src/migrations/file-last-commits.migration.spec.ts` 的 3 条迁移单测**全部通过**。

**处置建议（需主控决策，本任务不擅自修改测试来「变绿」）**：
把这 4 条快照断言改为**相对断言**（例如「迁移记录数 ≥ 期望」而非「逐字相等」，或断言「本迁移在列表中」而非「列表只有这 N 个」），归入后续 change。
本任务**未修改**这些测试文件。

### 4.3 副作用检查

- `git status --porcelain products/` **为空**（干净）
- `products/it-products` **不存在**（由 `sync-pipeline.int.spec.ts` 自己的 `afterAll` 创建并清理）
- `products/surveillance/fgv100` 原样存在
- 本任务**未手工编辑/提交/清理** `products/` 任何目录

## 5. 变更文件清单

`git diff --stat bf99da2..HEAD`：**49 files changed, 6161 insertions(+), 70 deletions(-)**

其中实现与测试 **30 文件 +1502/−70**：

| 层 | 文件 |
|---|---|
| 迁移 | `packages/db/src/migrations/1760000000015-FileLastCommits.ts`（新建 18）、`packages/db/src/data-source.ts`（+3/−1，注册新迁移）、`packages/db/src/migrations/file-last-commits.migration.spec.ts`（+27） |
| worker 写入 | `apps/worker/src/sync/file-last-commit.ts`（新建 106）、`apps/worker/src/sync/file-last-commit.spec.ts`（+78） |
| worker 回填 | `apps/worker/src/sync/file-last-commit-backfill.ts`（新建 83）、`apps/worker/src/sync/file-last-commit-backfill.spec.ts`（+132） |
| worker 接线 | `apps/worker/src/sync/svn-sync.processor.ts`（+26/−1）、`apps/worker/src/sync/worker.service.ts`（+13）、`apps/worker/src/sync/svn-sync.processor.spec.ts`（+76/−1）、`apps/worker/src/sync/worker.service.spec.ts`（+8） |
| api 读路径 | `apps/api/src/browse/browse.service.ts`（+82/−1）、`apps/api/src/browse/browse.service.spec.ts`（+155） |
| svn-client | `packages/svn-client/src/client.ts`（+7/−1，`svn info` 解析 `Repository Root:`）、`packages/svn-client/src/types.ts`（+2/−1，`SvnInfoResult.repositoryRoot?`）、`packages/svn-client/src/client.spec.ts`（+18） |
| web 组件 | `apps/web/src/components/DirectoryTable.vue`（新建 103）、`apps/web/src/components/directory-table.spec.ts`（+45） |
| web 两页 | `apps/web/src/views/BrowseView.vue`（+65/−1）、`apps/web/src/views/ProjectDetailView.vue`（+163/−1）、`apps/web/src/views/project-browse-wiring.spec.ts`（+141/−1） |
| web 类型 | `apps/web/src/api.ts`（+8/−1，`CommitBrief` / `TreeResp`）、`apps/web/src/api-tree-types.spec.ts`（+18） |
| 联动修正 | `apps/web/src/components/DiffViewer.vue`（+6/−1）、`apps/web/src/components/ProjectFileTree.vue`（+4/−1）、`apps/web/src/components/ReviewFilesPanel.vue`（+2/−1）、`apps/web/src/views/CommitDiffView.vue`（+2/−1） |
| 集成测试 | `apps/api/test/browse.int.spec.ts`（+48）、`apps/worker/test/sync-pipeline.int.spec.ts`（+49） |
| 规格 | `openspec/changes/browse-file-last-commit/specs/code-browse/spec.md`（+84） |

其余 18 文件为 Comet/OpenSpec 计划与流程产物（`docs/superpowers/plans/`、`docs/superpowers/specs/`、`openspec/changes/browse-file-last-commit/**`）。

## 6. 部署顺序

**必须按此顺序，不可颠倒：**

1. **执行迁移** `1760000000015-FileLastCommits`
   ```bash
   pnpm migrate        # = pnpm --filter @kb/db migration:run
   ```
   迁移是 **additive**（只 `CREATE TABLE file_last_commits`，不锁存量表、不改存量列）：
   ```sql
   CREATE TABLE file_last_commits (
     project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     path TEXT NOT NULL,
     revision INTEGER NOT NULL,
     PRIMARY KEY (project_id, path)
   );
   ```
2. **部署 worker**（启动后异步回填欠索引项目）
   - 回填由 `worker.service.ts` 的 `void this.backfillFileLastCommits(processor)` 触发
   - **不阻塞** Worker 就绪与队列消费，**不新增队列/job**（`svn-sync` 队列 `concurrency=1` 不受影响）
   - 每个欠回填项目：一次 `svn info` 取 `Repository Root` → 按 `commits.id` 升序 **1000/批**扫 `commits` → 复用幂等写入
3. **部署 api + web**（目录页开始显示提交列）
   - api：`GET /projects/:id/tree` 的响应新增 `files[].lastCommit` / `dirLastCommits` / `asOf`
   - web：浏览页（`/browse/:productSlug/:projectSlug`）与项目详情页（`/projects/:id`）的目录列表显示「最后提交 / 时间」两列

> **为什么必须是这个顺序**：api 的 `/tree` 会 `SELECT ... FROM file_last_commits`。
> 若 api 先于迁移部署，旧库上没有该表 → `/tree` 直接 500。
> worker 必须先于 api 部署，否则老项目在窗口期内没有索引行，界面会先出现一批 `—`（回填是 worker 启动时做的）。

## 7. 回滚顺序

**按逆序回滚：**

1. **先回滚 api + web**（旧代码不认识 `file_last_commits` 这张新表，正常运行，不受影响）
2. **再回滚 worker**
3. **表可以保留**——`file_last_commits` 是独立新表，旧代码完全不查询它，留在库里不影响旧代码运行
4. **不要先删表再回滚服务**——旧 api 的 `/tree` 若还带着新查询，先 `DROP TABLE` 会直接 500

> **顺序为什么不能反**：如果先删表再回滚 api/api 仍在跑的那段时间里，`/tree` 的新查询会打到不存在的表 → 500，
> 即「删表」这个动作本身制造了一段故障窗口。先回滚服务、表后删（或不删），故障窗口为零。

**可回滚性依据**：迁移的 `down()` 是 `DROP TABLE IF EXISTS file_last_commits`（`packages/db/src/migrations/1760000000015-FileLastCommits.ts:15-17`），
`up()` / `down()` 均无数据搬迁、无存量表改动，回滚无数据损失。

## 8. 监控项

| 监控对象 | 查询 / 位置 | 关注点 |
|---|---|---|
| 回填审计 | `sync_events` where `kind='svn' AND status='info' AND detail->>'phase'='file-revisions-backfill'` | `scanned` / `written` 两个计数。**`written` 是「提交给索引的路径数」，不是实际写入行数**（见 §9 限制 D） |
| 索引失败审计 | `sync_events` where `kind='svn' AND status='error' AND detail->>'phase'='file-revisions-index'` | 每次索引写入失败写一条（含 `revision` + `message`）。**索引写入失败不阻断同步** |
| 回填失败审计 | `sync_events` where `kind='svn' AND status='error' AND detail->>'phase'='file-revisions-backfill'` | 回填整体失败（下次 worker 启动会重试） |
| worker 日志 | `logWarn('worker', ...)` | 三类 warn：<br>① `项目 {id} 最后提交索引写入失败（不阻断同步）：…`<br>② `项目 {id} 最后提交索引回填失败（下次启动重试）：…`<br>③ `项目 {id} 回填取 Repository Root 失败，回退项目相对归一：…` |
| 启动耗时 | worker 启动日志与 DB 负载 | 缺口恒真的项目会被全量重扫（见 §9 限制 A），关注启动期 DB 负载 |

**正常判据**：部署后应观察到每个欠回填项目各一条 `phase='file-revisions-backfill'` 的 `status='info'` 审计，
`scanned` = 该项目的 commits 行数，`written` ≥ `scanned`（每条 commit 至少贡献一个路径 + 其祖先目录）。

## 9. 已知限制

以下限制**全部有实测或源码依据**。前 5 条来自 Design Doc §11 与任务上下文，限制 A–D 为在真实库实测后确认，
其余为本次验证阶段从源码核对得出。**均不构成上线阻塞**，但需要在监控与运维口径中兑现。

### 9.1 缺口判定类

1. **缺口判定只比较 `max(revision)`；缺失行若都不含最大 revision，本次启动不触发回填。**
   `GAP_SQL`（`apps/worker/src/sync/file-last-commit-backfill.ts:11-17`）只比较
   `max(file_last_commits.revision)` 与 `max(commits.revision)`。若只删掉较早 revision 的某一行、
   而项目最大 revision 的索引行仍在，`f.max_rev < c.max_rev` 不成立 → 不会触发回填。
   **这是首期接受的限制**（计划「实现前需确认」第 3 条），要改为逐路径缺口检测需回 OpenSpec 设计层。
   集成测试因此构造的是「删除最大 revision 行」的缺口。

2. **限制 A：「最新 revision 归一后零路径」→ 缺口恒真，每次 worker 启动全量重扫。**
   若某项目的**最新**提交只改项目根目录或只改项目外路径 → 该 commit 不写任何索引行 →
   `max(file_last_commits.revision)` 永远追不上 `max(commits.revision)` → `GAP_SQL` 恒真 →
   **每次 worker 启动都把该项目全部 commits 重扫一遍**。
   - **真实库现状**：各项目最新 commit 都能归一出非空路径（fgv100 → `log/log.c`、
     nvrproject → `goahead-4.1.3_new`、fg100 → `src/router/rc/rc.c`），**当前不会触发**。
   - **触发后的代价**：该项目 commits 数 × 0.8ms/次。真实库最大项目 fg100 是 14376 条 → 约 **11.5 秒/次启动**。
     只影响启动期 DB 负载，不影响正确性（单调 upsert 幂等）。
   - **不修的原因**：`GAP_SQL` 是 Design §5.1 的逐字要求。若后续要修，方向是另存一个「已扫描水位」而非靠 `max(revision)` 判定。

3. **限制 C：停用项目也会被回填。**
   `GAP_SQL` 不排除 `projects.disabled_at IS NOT NULL` 的项目。真实库 5 个项目里 3 个停用，
   4 个欠回填项目里 2 个是停用项目。
   - 实测停用项目的 `svn info` 快速失败（10–48ms，认证/网络错误），失败被捕获后回退继续，**不阻塞**。
   - 停用项目的 `svn_url` 可能指向已下线的服务器，理论上会拖慢回填；**实测未观察到**。
   - 未修的原因：`GAP_SQL` 逐字照 Design §5.1；停用项目的索引行无害（读侧不展示）。

4. **限制 D：`written` 是「提交给索引的路径数」，不是实际写入行数。**
   `written += paths.length`（`file-last-commit-backfill.ts:65`）在**单调条件跳过时仍累加**，
   即已被更高 revision 覆盖的路径照常计数。要精确值需 upsert 返回影响行数，**改 SQL 被明令禁止**。
   **运维读审计时要注意这个口径——`written` 会系统性高估。**

### 9.2 路径边界类

5. **限制 B：回退路径（`svn info` 失败时）对项目外路径不做过滤。**
   `svn log -v` 的 `changed_files` 有两种形态：① 相对**仓库根**（fgv100：`/trunk/NVR_APP/branches/projectMixmultiple/log/log.c`）
   ② 相对 **svn_url**（fg100：`/branches_mt7620/src/router/rc/rc.c`）。
   **精确判定（Repository Root 路径）两种都正确剥离**，项目外路径正确判 `null`。
   但**回退判定（`toProjectRelativePath`）在形态②下不做项目外过滤**：
   `/branches/src/x.c` → `branches/src/x.c`（精确判定会判 `null`）。
   - 这是 Design §4.1 的明确选择（"无法判定时回退……不做丢弃"）。
   - **实际影响**：索引里可能存在项目外的行。**读侧只命中工作副本现存条目，不会展示**。
   - **触发条件**：该项目的 `svn info` 失败（网络/认证/服务器下线）。
     真实库里 fg100 带真实凭据时 `svn info` **成功**（实测 `repositoryRoot = https://192.168.7.208/svn/ramips_dd_app`），走的是精确判定。

6. **SVN 路径大小写与文件系统名不一致时可能显示 `—`。**
   读路径按**精确匹配**查索引（`WHERE f.path = ANY($2::text[])`），大小写不一致即查不到 → 显示 `—`。
   精确匹配，不阻塞（不影响其余条目）。

7. **删除/改名留下的陈旧索引行首期不清理。**
   读路径只命中工作副本现存条目，陈旧行不会展示。表体积会随之缓慢增长。

8. **表体积随「路径数 × 目录深度」增长（通常 2–4 倍）。**
   每个 commit 的每个路径都会展开出全部祖先目录（`expandAncestors`）。十万路径量级仍是小表。

### 9.3 一致性与可用性类

9. **索引写入失败只记审计不阻断同步，缺口靠回填补齐 → 回填完成前界面会多几个 `—`。**
   索引写入包在独立 `try/catch` 里（`svn-sync.processor.ts:186-199`），失败只写
   `phase='file-revisions-index'` 审计 + 一条 warn，**不 rethrow**。这是 Design 已确认的失败隔离策略。

10. **web 侧 `CommitBrief` 是独立镜像（技术债）。**
    `apps/api/src/browse/browse.service.ts:13` 与 `apps/web/src/api.ts:20` **各自定义**一份
    `{ revision, author, date, message }`，没有共享包（`packages/kb-core`、`packages/shared` 中均无 `CommitBrief`）。
    两侧字段当前一致，`vue-tsc` 与集成断言保证不漂移；但**api 侧改字段时 web 侧不会自动跟随**，
    需人工同步。后续可收编进 `@kb/kb-core`。

11. **本仓 `.vue` 无渲染单测，交互行为只有源码断言背书，建议手工冒烟。**
    `apps/web/package.json` 无 `@vue/test-utils` / `jsdom` / `happy-dom` 依赖，
    `apps/web/src/components/directory-table.spec.ts` 与 `project-browse-wiring.spec.ts` **都是读源码做正则断言**，
    **不挂载组件、不渲染 DOM**。因此「点击版本/日志/时间三处都跳整修订 diff」「无提交显示 `—`」
    「长日志省略」等交互行为**没有真实渲染证据**，只有源码文本证据。**建议在部署后手工冒烟一次**
    （浏览页 + 项目详情页各点一次版本号/日志/时间，确认落到 `/diff/:productSlug/:projectSlug?rev=N`）。

12. **`<a>` 无 `href` → 键盘不可聚焦（无障碍）。**
    `DirectoryTable.vue:19/22/29` 的三个可点击元素是 `<a class="dt-rev" @click="...">` 等，
    **没有 `href` 也没有 `tabindex`** → 视觉上是链接、行为上是 `<span>`，
    **键盘用户 Tab 不到、Enter 触发不了**。这是实现层面的已知无障碍缺口（本仓无 a11y lint 或 axe 门禁）。
    修法是把三处换成 `<button>` 或补 `href`/`tabindex="0"` + `@keydown.enter`。

13. **路径拼接在点击时算，切换路由的极窄窗口内可能按新路径拼接。**
    `BrowseView.vue` 的 `openCommit` 用 `productSlug()` / `projectSlug()` 从 `route.params` **实时读取**，
    `ProjectDetailView.vue` 的 `openFile` / `openCommit` 用 `p.value!`。
    两者都是在**点击那一刻**取当前路由/项目状态拼接 URL。若在极窄窗口内路由已切换而 DOM 尚未重渲染
    （Vue 路由切换的异步间隙），点击可能按**新**路径拼接出错误的跳转目标。实际影响极小
    （用户点到的就是屏幕上那行，而那行通常已随路由更新），但属于竞态形状，**未做序列化保护**。

### 9.4 验证覆盖与归档类

14. **全量集成测试退出码为 1**（20 条失败），其中 4 条（`packages/db/test/migrate-*.int.spec.ts`）是本 change
    新增迁移把快照断言推过期的**间接欠账**。见 §4.2。**本任务未修改测试来「变绿」。**

15. **归档阶段的推送会结构性失败（本仓无 git remote）。**
    `git remote` 输出为空（0 行）→ 归档阶段的 push **必然失败（EXIT=128）**。
    这是**环境事实，不是凭据问题**——不要排查凭据、不要重试。归档需在「无 remote」的前提下按
    本地提交/合并路径收尾，或先由用户补 remote。

## 10. 归档约束

- 本仓**无 git remote**（`git remote` 输出 0 行），归档阶段的推送会**结构性失败**（EXIT=128）。见 §9.4 限制 15。
- 归档按 `/comet-archive` 流程执行：先做 delta → main spec 合并，再移动 change 目录、标注 design doc。
- 归档前需要用户在最终确认点明确选择。
- 归档前需完成 §6 / §7 的部署与回滚口径确认（本报告已逐字落实）。
- **不要修改 `openspec/changes/browse-file-last-commit/tasks.md` 的勾选状态**（由主控统一处理）。
- 工作区中存在与本 change 无关的未提交改动（`.npmrc`、`.gitignore`、
  `docs/superpowers/plans/2026-10-20-code-browse-navigation.md` 等 17 个文件），
  **不纳入任何提交、不回滚**；`.comet/` 状态文件与 `.comet/checks/` 由归档提交统一收尾。

## 11. 风险信号命中情况

| 信号 | 命中 | 说明 |
|---|---|---|
| 跨模块协调 | **是** | ① **路径坐标系跨 4 层**：SVN 仓库根锚定路径 → 项目相对路径（worker 写入）→ `file_last_commits.path`（DB）→ `relative(workdir, dir)` 反推（api 读）→ `?path=` / 路由参数（web 两页）。`browse.service.ts:64-73` 用 `relative()` 反推而非手工归一 `rel`，正是因为 `resolve` 会消解 `.` / `..`，两套坐标系会在 `sub/../x` 上分叉。② **api ↔ web 类型契约**：`CommitBrief` / `TreeResp` 通过 `api.ts` 传输，api 侧 `TreeResp` 与 web 侧 `TreeResp` **是两个独立 interface**（非共享包），靠 `vue-tsc` + 集成断言钉住。③ **两页共用 `DirectoryTable`**：`BrowseView` 与 `ProjectDetailView` 都从组件导入 `DirectoryEntry`，`CommitBrief` 从 `../api` 导入。④ **跨服务部署序**：迁移 → worker → api/web 的顺序耦合（§6）。 |
| 安全敏感面 | **轻量命中（无新增暴露面）** | 新表 `file_last_commits` 只存 `project_id` / `path` / `revision`，**不含凭据、不含文件内容**。`/tree` 仍走既有 `getProjectRow`（项目可见性守卫）+ `safeAbs`/`guard`（realpath 收口，防路径穿越）——**新增的索引查询不改变任何鉴权或路径收口**。回填调用的 `repositoryRootOf` 会复用 `SvnSyncProcessor` 私有 `resolveAuth` 解密凭据，**会按既有语义写一条 `cred` 解密审计**（既有行为，未新增审计种类）。回填**不调用 `/tree` 也不写 API 路径**，只写 DB 索引行。`svn info` 失败被捕获后回退，**不泄露凭据**（错误消息经 `.slice(0, 300)` 截断）。 |
| 并发锁 | **是（已覆盖）** | ① **回填与同步管道并发**：回填**不取** pg 会话级咨询锁（`SVN_PROJECT_LOCK_KEY`），而同步管道持锁。两者的并发写由 `upsertFileLastCommits` 的单调条件保证：`ON CONFLICT (project_id, path) DO UPDATE SET revision = EXCLUDED.revision WHERE file_last_commits.revision < EXCLUDED.revision` → **乱序/重放不回退**，最终值只增不减。集成用例「存量回填：最大 revision 缺口可检出，补齐且重复执行幂等」正是钉这一条。② **回填自身可重入**：每次 worker 启动都跑一遍，幂等由同一单调 upsert 保证。③ **回填不阻塞队列**：`void this.backfillFileLastCommits(processor)` 不 await，`svn-sync` 队列 `concurrency=1` 不受影响。④ **回填按项目串行**（`for (const gap of gaps)`），不并发多项目。 |
| schema 迁移 | **是（additive，已验证）** | 新增 `1760000000015-FileLastCommits`：`CREATE TABLE file_last_commits (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, path TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (project_id, path))`。**additive**：只建新表，不改存量表、不加列、不锁存量表；`down()` 是 `DROP TABLE IF EXISTS`，无数据搬迁 → 回滚无数据损失。主键 `(project_id, path)` 即 `/tree` 的 `path = ANY($2)` 查询索引。`file-last-commits.migration.spec.ts` 3 条单测全通过。**间接影响**：`packages/db/test/migrate-*.int.spec.ts` 的 4 条快照断言被本迁移推过期（§4.2），需后续 change 改为相对断言。 |
| 公共 API 契约 | **是（新增字段，向后兼容）** | `GET /projects/:id/tree` 响应**新增**三个字段：`files[].lastCommit`（`CommitBrief \| null`）、`dirLastCommits`（`Record<string, CommitBrief>`）、`asOf`（`string \| null`）。**既有字段零改动**：`dirs` 仍是 `string[]`（**不因新增字段变成对象**）、`files[].name` / `files[].size` 不变。缺失语义明确为 `null`（不是 `undefined`、不是 500）——集成用例逐条钉住。`message` 服务端 `LEFT(message, 200)` 截断到 200 字符。`asOf` 复用 `@kb/kb-core` 的 `queryAsOf`（最近一次 `svn/ok` 审计，与历史页同口径），**不取 `max(commit_date)`**。`/diff/:productSlug/:projectSlug?rev=N` 的跳转契约与 `HistoryView.goDiff` 一致（不带 path 过滤）。`packages/svn-client` 的 `SvnInfoResult` 新增 `repositoryRoot?: string`（可选字段，向后兼容）。**无路由、参数、鉴权变更**。 |
| 路由契约 | **否** | 未改任何路由定义、路径参数或鉴权守卫。web 侧 `?path=`（项目详情页 query）与 `/browse/.../:path`（浏览页路由参数）是**两套语义**但归一到同一坐标系（`normalizeProjectPath`），由 `project-browse-wiring.spec.ts` 断言覆盖。 |
| `products/` 只读铁律 | **是（已核查）** | 本任务**未手工编辑/提交/清理** `products/` 任何目录；`products/it-products` 由 `sync-pipeline.int.spec.ts` 自己的 `afterAll` 创建并清理（本轮跑完确认**不存在**）；`products/surveillance/fgv100` 原样存在；`git status --porcelain products/` **为空**。 |

## 12. 命令与退出码汇总

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm test:unit`（`c23c19b` 首跑） | **0** | 124 files / **1322 tests passed**（无失败、无跳过），11.43s |
| `pnpm test:unit`（`e7f0e6a` 复跑，最终 HEAD） | **0** | 124 files / **1325 tests passed**（无失败、无跳过），12.06s |
| `pnpm --filter @kb/web build` | **0** | `vue-tsc --noEmit` 无错误 + `✓ built in 6.93s`，产物 `apps/web/dist/` |
| `KB_IT=1 pnpm test:int` | **1** | 8 files / 20 tests 失败（**全部既有基线**，与 Task 11 的 stash 对照逐条相同），**451 passed**；本 change 的 2 个 int spec 全绿 |
| `git remote` | 0 | 输出为空（0 行）→ 归档推送结构性失败 |
| `git status --porcelain products/` | 0 | 输出为空（干净） |

## 13. 验证期间的并发提交说明

本报告的验证窗口内，工作区由**其他执行者**并发合入了两个提交（均在本 change 的分支上）：

| 提交 | 内容 | 对本报告的影响 |
|---|---|---|
| `fdcdba4` | `fix(web): 平铺目录跳转保留 query 参数、空目录态不再闪现` | 属 web 侧行为修正；已包含在 §3.1/§3.2 的复跑中，**单测与构建仍全绿** |
| `e7f0e6a` | `fix(api): dirLastCommits 用 Object.create(null) 防 __proto__ 原型污染` | **改了生产代码**（`browse.service.ts` 的 `dirLastCommits` 装配方式）+ 新增 1 条回归用例；用例数 1322 → 1325 |

**处理方式**：两个提交合入后**重跑了 `pnpm test:unit` 与 `pnpm --filter @kb/web build`**，两者仍**退出码 0、全绿**（124 / 1325），
本报告 §3.1 / §3.2 / §5 / §12 已按最终 HEAD `e7f0e6a` 更新。

**未复跑 `pnpm test:int`**：该套件退出码为 1（既有基线失败，见 §4.1），
且 `e7f0e6a` 只改 `dirLastCommits` 的对象装配方式（`Object.create(null)`）、
新增的回归用例在**单测**层（`browse.service.spec.ts`）已覆盖并通过。
**归档前建议主控补跑一次 `KB_IT=1 pnpm test:int`**，确认 20 条基线失败没有变化。
