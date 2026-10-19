# project-disable Proposal

## Why

平台以固定间隔轮询每个项目的 SVN 提交（`projects.watch_interval_sec`，未配置回落全局默认 60s）。`watch-scheduler.service.ts` 的 `reconcileAll` 无条件为**每一个** projects 行建立 repeatable 调度，`watch.processor.ts` 的 `runProjectWatch` 每轮都真的去 `svn log`——因此项目一旦停止维护，这条链路仍会永远跑下去。当前库里的项目 4/6 就是活证据：它们已无人维护，却仍在每 60s 产生一轮真实空转（svn 调用 + 审计行 + 潜在的终态失败告警），既浪费 SVN 带宽与 worker 时钟，又把真正的异常淹没在噪声里。

平台此前没有任何「停止维护」的杠杆。唯一的止血办法是管理员手工把 `watch_interval_sec` 调到上限 86400，但语义错位（那是「轮询慢一点」，不是「不再轮询」），且需要逐项目手工维护、无人知道这个值代表什么。

## What Changes

- **项目停用/恢复（可逆，不是删除）**：`projects` 新增可空列 `disabled_at TIMESTAMPTZ`——`NULL` = 启用中，非 `NULL` = 已停用并记录停用时刻。`PATCH /admin/projects/:id` 新增停用/恢复字段，**仅 admin**（进 `INFRA_FIELDS` 分级闸）。不做硬删除：`commits`/`reviews`/`sync_events` 等外键与历史数据必须保留。
- **停用即停止一切自动活动**：① 调度对账不再为停用项目建立 repeatable 调度（已有调度会被对账按 key 删除）；② `runProjectWatch` 入口加停用闸门——这是轮询与 post-commit hook 唤醒的**唯一汇合点**，hook 唤醒因此一并兜住；③ 三个手动触发（`POST /admin/projects/:id/import|sync|reindex`）对停用项目返回 409；④ 已排定的评审超时提醒/升级任务对停用项目静默（不提醒、不升级，也**不**改评审状态）。
- **读侧保持可用但明示已停用**：停用**不**阻断检索/浏览/历史/问答/MCP 的读访问——索引是冻结而非失效，「停止维护」不等于「数据不可读」。停用状态由**项目资源本身**承载（`ProjectViewDto.disabledAt`、MCP 项目元信息）：web 项目列表标注并默认折叠已停用项目、项目详情页显示「已停用」与停用/恢复按钮；问答面在既有 SSE `notice` 事件流里补一条已停用提示，避免把冻结索引的答案当成当前事实。
- **审计**：停用/恢复写审计（`AuditKind` 新增成员，detail 白名单 `{action, actor:{id,username,role}, reason?}`），管理端「同步事件」时间线因此能回答「谁在什么时候因为什么停的」。
- **不动**：`PROJECT_STATUS` 语义（`creating|syncing|ready|error`）与 `projects.status` 的写入归属（那是同步管道的）；`products.status` 的既有「停用」（**已知缺陷**，见 Impact）；SVN 凭据加密与掩码纪律；项目创建/删除；`products/` 只读原则；新增 `KB_*` 环境变量（本 change 不需要）。

## Capabilities

### New Capabilities

（无——停用是对既有「项目管理」「提交轮询」「评审超时」三块能力的收窄与补全，不引入新能力。）

### Modified Capabilities

- `kb-admin-management`：「产品与项目管理」补项目级停用/恢复（admin-only，进基础设施字段分级闸）；「导入触发与同步状态监控」补「停用项目拒绝手动触发（409）」。
- `commit-watch-notify`：「提交轮询监听」补「停用项目不再轮询（含 hook 唤醒路径）」。
- `code-review-workflow`：「评审人路由与超时提醒」补「停用项目的已排定超时提醒/升级静默」。

## Non-Goals

- **不**改 `PROJECT_STATUS`：不新增 `disabled` 状态、不改变 `projects.status` 的语义或写者。
- **不**做硬删除/归档迁移：停用可逆，且不触碰历史数据与工作副本。
- **不**执行产品的停用：`products.status ∈ {active,disabled}` 目前有完整的 REST + 管理端 UI 却**无任何执行点**，属既有缺陷，本轮只记录不修（见 Impact）。
- **不**在停用时自动收尾评审/通知：停用只「静默后续活动」，不代人做决定。
- **不**拦截读访问，也**不**给每个读响应各加停用字段（读侧契约零变更）。
- **不**停用后清空 `projects.status`/`error_msg`：那两列归同步管道，停用不写它们。
- **不**新增环境变量、不引入 api→worker 的新通道（沿用既有的每 tick 调度对账自愈）。

## Impact

- **db**：新迁移 `1760000000013-ProjectDisable`（`ALTER TABLE projects ADD COLUMN disabled_at TIMESTAMPTZ`，additive nullable，存量行全 NULL ⇒ 全部语义为「启用中」）；`ProjectEntity` 加列；`packages/db/src/data-source.ts` 的 `migrations` 数组尾部追加。`sync_events.kind` 是 `VARCHAR(16) NOT NULL` 且**无 CHECK**，新增审计 kind 不需要迁移，但成员名必须 ≤16 字符。
- **api**：`projects/dto.ts`（新 DTO 字段 + `present` 约定）、`projects.service.ts`（`INFRA_FIELDS` 追加 + SET 分支 + 审计）、`projects.view.ts`（白名单显式加 `disabledAt`）、`sync.controller.ts`（三个触发 409）、`packages/shared/src/dto.ts`（`ProjectViewDto` 加 `disabledAt`）。
- **worker**：`watch/watch-scheduler.service.ts`（`reconcileAll` 的 select 加 `disabledAt` 并跳过停用行）、`watch/watch.processor.ts`（`runProjectWatch` 入口闸门）、`review/timeout.processor.ts`（投影加 `p.disabled_at` + 静默提前返回）。
- **kb-core**：`audit.ts`（`AuditKind` 新成员）、`project.ts`（`ProjectRow` 加 `disabled_at` 类型——SQL 本是 `SELECT p.*`，纯类型补全、无 SQL 变更）、`projects-meta.ts`（`ProjectMeta` 加字段 + `listProjectMetas` 两个分支的 SQL 补列，供 MCP `kb_projects` 与 web 展示）。
- **web**：`ProjectListView.vue`（已停用标注 + 默认折叠 + 「显示已停用」切换）、`ProjectDetailView.vue`（管理卡停用/恢复按钮，admin-only）、`StatusBadge.vue`（`disabled → info` 样式早已存在，本项目首次启用它）、`api.ts`（PATCH helper）。
- **docs**：`docs/kb-platform/architecture.md`（迁移数 12→13、§4 `projects` 行、队列章节）、`user-guide.md` §3.7、`software-manual.md` §6.1、`deploy.md` 与 `server-deploy-runbook.md`（本轮带 1 个迁移，升级须重跑 migrate）、CLAUDE.md/AGENTS.md 速览段。
- **测试**：`apps/api/test/projects-config.int.spec.ts`（PATCH 停用/恢复 + 分级拒绝 + 幂等）、`apps/api/test/sync-trigger.int.spec.ts`（三触发 409）、`apps/worker/src/watch/watch.processor.spec.ts` 与 `watch-scheduler.spec.ts`（闸门 + 对账跳过）、新增 web wiring spec。
- **已知缺陷（本轮不修，仅记录）**：`products.status ∈ {active, disabled}` 有完整的 `PATCH /admin/products/:id` 与「停用/启用」按钮，却**没有任何一条查询读它**——产品停用是纯装饰。项目停用必须避免重演这个模式：闸门落在真正的执行路径（`reconcileAll` + `runProjectWatch`）上，而不是只加一列和一个徽标。
