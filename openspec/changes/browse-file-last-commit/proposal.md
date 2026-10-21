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
