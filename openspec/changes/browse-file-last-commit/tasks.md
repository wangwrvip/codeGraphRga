# Tasks

## 1. 数据层

- [ ] 1.1 新增迁移 `packages/db/src/migrations/1760000000015-FileLastCommits.ts`：建表 `file_last_commits(project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, path TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (project_id, path))`，`down` 删表；验证：`pnpm migrate` 在 dev 库执行成功，`down` 可干净删表，`pnpm --filter @kb/db build` 通过

## 2. worker：同步写入与存量回填

- [ ] 2.1 新增 `apps/worker/src/sync/file-last-commit.ts`：导出纯函数，把 `svn log` 的 `changedFiles` 归一为项目相对路径、丢弃空路径/项目外路径、展开祖先目录并去重；项目外过滤用 `Repository Root` 推导项目仓库相对路径（仅保留该前缀及其下路径），项目即仓库根或 `svn_url` 非 URL 时按项目相对处理，无法解析时回退 `toProjectRelativePath` 的既有语义；为 `packages/svn-client` 的 `SvnInfoResult` 增加可选 `repositoryRoot`（从 `svn info` 的 `Repository Root:` 行解析，纯增量）；单测覆盖仓库根项目、项目子目录、项目外兄弟路径、子树相对、根级文件、非 URL 形态、重复路径、空输入
- [ ] 2.2 在 `svn-sync.processor.ts` 第 ④ 步 `commits` upsert 后调用批量写入索引（`unnest` + `ON CONFLICT ... WHERE revision < EXCLUDED.revision`）；索引写入包独立 try/catch，失败写 `sync_events(kind='svn', status='error', detail={phase:'file-revisions-index', revision, message})` 且不 rethrow；单测断言 SQL 文本、参数、「同一 commit 只发一条语句」、乱序不回退，以及索引写入失败不阻断同步
- [ ] 2.3 在 `worker.service.ts` 启动流程加入异步存量回填：对每个项目比较 `max(file_last_commits.revision)` 与 `max(commits.revision)`，无索引行或前者落后才回填；按 `commits.id` 升序从 0 分页 1000/批，复用 2.2 的幂等写入，结束写 `sync_events(kind='svn', status='info', detail={phase:'file-revisions-backfill', scanned, written})`；单测断言缺口判定（零行与部分行）、分页游标、幂等重入与审计落点

## 3. API：`/tree` 增量字段

- [ ] 3.1 `BrowseService.tree` 扩展响应：`files[]` 增加 `lastCommit`，新增 `dirLastCommits` 与 `asOf`；用一次 `path = ANY($2)` 查询 join `commits`（`LEFT(message,200)`），`asOf` 复用 `@kb/kb-core` 的 `queryAsOf`（最近一次 `svn/ok` 审计，与历史页同口径），不取 `max(commit_date)`；`dirs` 保持 `string[]`；单测覆盖命中、索引缺失、join 缺失、空目录、`asOf=null` 与 200 字符截断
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
