# Comet Design Handoff

- Change: project-disable
- Phase: design
- Mode: compact
- Context hash: c0017a04a91ad09af1c37ea6e6c6b58f0af01aa70de882fa8f769ee49931f2f4

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/project-disable/proposal.md

- Source: openspec/changes/project-disable/proposal.md
- Lines: 1-48
- SHA256: 9111d839dfe0e275a95ea68b53b95b0da1147536a22cb4427af307d8b551e3e7

```md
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

```

## openspec/changes/project-disable/design.md

- Source: openspec/changes/project-disable/design.md
- Lines: 1-111
- SHA256: 65e73be2f17f7d76fd04e627cc78c3f0945e2827b771552d93a8d944395e024c

[TRUNCATED]

```md
# project-disable Design（高层框架）

## Context

- **现状**：`watch-scheduler.service.ts` 的 `reconcileAll` 无条件为每个 projects 行 upsert 一个 repeatable 调度（key = `watchJobId(id)`），`watch.processor.ts` 的 `runProjectWatch` 每轮经同步管道真的调 svn。项目 4/6 已无人维护却仍每 60s 空转。
- **唯一止血手段**是管理员手工把 `watch_interval_sec` 调到上限 86400——语义错位（「轮询慢一点」≠「不再轮询」）且需逐项目维护，无人知道这个值代表什么。
- **平台既有两支停用先例**：`users.disabled`（boolean，登录与既有会话被 401 拒绝，有真实执行点）与 PAT 的 `revoked_at`（可空时间戳，生命周期 + 时刻语义）。第三支是反面教材：`products.status ∈ {active,disabled}` 有完整 REST 与管理端 UI，却**没有任何一条查询读它**。
- **约束**：`projects.status` 归同步管道（管道首行置 syncing、终态回写），不能承载停用标记；`sync_events.kind` 是 `VARCHAR(16) NOT NULL` 且**无 CHECK**；`toProjectView` 是「凭据不出 API」的显式收口（新字段必须逐字段挑选）；`INFRA_FIELDS` 的向前兼容规则要求新 PATCH 管理字段默认进闸；队列消费者全部 `concurrency=1`。
- **既有汇合点**：post-commit hook 只写 Redis 唤醒键，由 wake-scan tick 提升成 watch job，与定时轮询同走 `runProjectWatch`——这是本设计选择闸门位置的依据。

## Goals / Non-Goals

**Goals:**

- 用一个可逆开关让「停止维护」的项目真正停止自动活动（定时轮询、hook 唤醒、三个手动触发、评审超时提醒/升级），而不是把轮询间隔调大。
- 停用生效应在**一个调度对账周期内**收敛，且不依赖 api→worker 的新通道、不依赖重启 worker——沿用既有的每 tick 全量调度对账自愈。
- 读侧零回归：索引冻结 ≠ 数据不可读。「已停用」由项目资源自身承载并显式标注，检索/浏览/历史/问答/MCP 的既有响应逐字不变。
- 可审计、可回滚：谁在何时因何停用/恢复可从既有同步事件时间线读到；停用不动任何历史数据。

**Non-Goals:**

- 不改 `PROJECT_STATUS` 语义与 `projects.status` 的写入归属。
- 不做硬删除/归档迁移（外键与历史数据必须保留）。
- 不修 `products.status` 的装饰性停用（仅记录为已知缺陷）。
- 不自动收尾评审/通知：停用只静默后续活动，不代人做决定。
- 不逐个读响应加停用字段，也不阻断读访问。
- 不新增 `KB_*` 环境变量，不新增 api→worker 通道。

## Decisions

**D1 停用位 = `projects.disabled_at TIMESTAMPTZ NULL`，不重载 PROJECT_STATUS。**
取 PAT `revoked_at` 这一支而非 `users.disabled`：本项目要回答「何时停的」（以及时间线里的「为什么」），可空时间戳一列同时给出「是否停用」（`IS NOT NULL`）与「停用时刻」，布尔会丢掉时刻。
备选 A：新增 `status='disabled'`——否，`status` 归同步管道，停用标记必被下一轮同步覆盖。
备选 B：布尔 `disabled`（照 users）——否，丢时刻；写 `now()` / 清 NULL 也比布尔翻转更能留下可审计的时间证据。
该列 additive nullable，存量行全 NULL ⇒ 语义天然是「全部启用中」，升级零行为变化。

**D2 正确性由执行入口闸门保证，调度过滤只负责省成本；两处都要。**
轮询与 hook 唤醒的唯一汇合点是 `runProjectWatch`。只改调度器 ⇒ hook 唤醒照样能触发同步；只加入口闸门 ⇒ 每 60s 仍留一个空转 job。故 ①`reconcileAll` 的 select 加 `disabledAt` 并跳过停用行（对账第 1 步会对 `desired` 中缺失的 managed scheduler 调 `removeJobScheduler`，即**真的撤销**重复调度）；②`runProjectWatch` 入口读 `disabledAt` 早退并写 `watch` 审计。生效延迟 = 一个 wake-scan tick（默认 10s），boot 与每 tick 都跑 `syncSchedules()`，无需重启。

**D3 停用仅 admin：`disabledAt` 进 `INFRA_FIELDS`。**
停用是「这个项目不再由我们维护」的运维决策，与 name/svnUrl/credentials/hookToken 同级，不应由项目管理员自行决定。`INFRA_FIELDS` 的向前兼容规则（新管理字段默认进闸，显式委托才移出）正好覆盖，无需新机制：非 admin 提交该字段即 403 整体拒绝、零部分落库。

**D4 手动触发返回 409，不是 403。**
403 的语义是「你没有权限做这件事」，而停用项目对 admin 同样拒绝 ⇒ 真相是冲突状态，与既有「项目索引未就绪 → 409」「项目 slug 已存在 → 409」同族。用 403 会把「换个人就能做」的错误信号传给调用方。名单外用户仍由 ProjectAccessGuard 以 404 同形拦截（不变），409 只对本来有权的人出现。

**D5 读侧只标注不拦截，标注落在项目资源上。**
「停止维护」≠「数据不可读」：索引是冻结的、仍然有效，阻断读访问会毁掉停用项目最有价值的档案用途，并改变既有读契约。单一事实源 = `ProjectViewDto.disabledAt`（web 列表/详情）与 MCP 项目元信息；检索/浏览/历史/MCP 命中响应**逐字不变**，避免契约扩散与回归面。QA 面只在既有 SSE `notice` 事件族加一条提示，不新增事件族、不改答案与引用口径。

**D6 评审超时静默落在 `TimeoutProcessor.run`，且不改评审状态。**
与既有「终态即静默」纪律同款：静默的含义是「这条提醒不再有意义」，不是「把评审结掉」——AI 与超时都不具备状态变更权。实现面只需在 `review(reviewId)` 投影里带上 `p.disabled_at`，在既有 `!row` 与终态两个早退之后加一个停用早退（不提醒、不升级、不写 escalated 去重行）。

**D7 审计 kind 新增成员，名字 ≤16 字符。**
现有 kind 无一覆盖「项目生命周期」：`project-access` 是白名单变更、`user-admin` 是账号管理，复用任一都会让时间线归因错位。`sync_events.kind` 是 `VARCHAR(16) NOT NULL` 且无 CHECK ⇒ 不需要迁移，但名字必须 ≤16；取 13 字符的 `project-admin`（与既有 `user-admin` 并列对称；`project-lifecycle` 17 字符会溢出）。detail 白名单 `{action:'disable'|'restore', actor:{id,username,role}, reason?}`，不落任何凭据材料。

**D8 停用原因不占列，落审计 detail（对发起时「disabled_at(+reason) 列」的收窄）。**
平台既有的生命周期动作（账号停用）不带原因列，其「为什么」都在审计 detail 里；管理端项目详情已有「同步事件」时间线，原因因此天然可见，且与「谁在何时停的」同处一处。**能力未减**：原因仍被记录、仍可经 API/时间线读到，只是不占一个列、不占一个 PATCH 字段。若后续需要在列表内直接展示原因，加列是纯 additive 的。

## 数据流（停用生效路径）

```
admin PATCH /admin/projects/:id { 停用位, reason? }
  │
  ├─ INFRA_FIELDS 闸：非 admin ⇒ 403 整体拒绝（零部分落库）
  ├─ SET disabled_at = now()           ──▶ projects
  ├─ writeAudit('project-admin',
  │     {action:'disable', actor, reason?}) ──▶ sync_events（时间线可见）
  └─ 响应/查询：ProjectViewDto.disabledAt
        └─▶ web 列表标注与折叠 · MCP 项目元信息 · QA notice

worker（无 api→worker 通道，最长一个 tick 收敛）
  wake-scan tick（默认 10s）
   ├─ runWakeScan ─▶ watchQueue.add(project-watch)   ← hook 唤醒同走此路
   └─ syncSchedules() ─▶ reconcileAll
        └─ 跳过 disabled_at 非 NULL 的行
             └─ reconcile 第 1 步：desired 缺失
                  ⇒ removeJobScheduler(key)   ← 既有重复调度被真正撤销

  runProjectWatch(projectId)      ← 定时轮询与 hook 唤醒的唯一汇合点
   └─ disabled_at 非 NULL ⇒ 审计 skip='disabled' + 返回空轮
        （不调 svn、不推进 last_synced_rev、不投递 impact/notify/review）

```

Full source: openspec/changes/project-disable/design.md

## openspec/changes/project-disable/tasks.md

- Source: openspec/changes/project-disable/tasks.md
- Lines: 1-33
- SHA256: e40c7efb5b27ec340a2fd8a55a4a31a71605029978440f7b094c06f8d256877b

```md
## 1. 数据层（迁移与实体）

- [ ] 1.1 新增迁移 `1760000000013-ProjectDisable`（`ALTER TABLE projects ADD COLUMN disabled_at TIMESTAMPTZ`，down 为 `DROP COLUMN IF EXISTS disabled_at`），类名 `ProjectDisable1760000000013`，并在 `packages/db/src/data-source.ts` 的 import 与 `migrations` 数组两处注册
- [ ] 1.2 `packages/db/src/entities/project.entity.ts` 补 `disabled_at` 列映射（可空 timestamptz）
- [ ] 1.3 `packages/shared/src/dto.ts` 的 `ProjectViewDto` 加 `disabledAt: string | null`；`apps/api/src/projects/projects.view.ts` 白名单逐字段补该字段（凭据不出 API 的收口纪律）
- [ ] 1.4 kb-core：`packages/kb-core/src/audit.ts` 的 `AuditKind` 加成员 `'project-admin'`（≤16 字符）；`packages/kb-core/src/project.ts` 的 `ProjectRow` 补 `disabled_at`；`packages/kb-core/src/projects-meta.ts` 的 `ProjectMeta` 加 `disabledAt` 并同步 `listProjectMetas` 的两个 SQL 投影分支

## 2. api（PATCH 停用/恢复与触发闸门）

- [ ] 2.1 `apps/api/src/projects/dto.ts`：`UpdateProjectDto` 加停用/恢复字段与停用原因字段，沿用 `present` 约定（避免 `@IsOptional()` 吞 null 打到 NOT NULL 列）
- [ ] 2.2 `apps/api/src/projects/projects.service.ts`：`INFRA_FIELDS` 追加该字段（非 admin 整体 403、零部分落库）；SET 分支置 `now()` / 清 NULL；写审计 kind `project-admin`（detail `{action, actor:{id,username,role}, reason?}`，不落凭据材料）；`toViewRow` 补 `disabledAt`
- [ ] 2.3 `apps/api/src/sync/sync.controller.ts`：`import`/`sync`/`reindex` 对停用项目返回 409（与既有冲突族同文案），`GET :id/events` 保持可读
- [ ] 2.4 api 测试：扩展 `apps/api/test/projects-config.int.spec.ts`（admin 停用/恢复落库与回显、项目管理员停用 403 整体拒绝、停用与恢复幂等、原因出现在同步事件时间线）与 `apps/api/test/sync-trigger.int.spec.ts`（停用项目三触发 409、恢复后 202 受理）

## 3. worker（真正停轮询）

- [ ] 3.1 `apps/worker/src/watch/watch-scheduler.service.ts`：`reconcileAll` 的 select 加 `disabledAt` 并跳过停用行（对账据此撤销其既有重复调度）
- [ ] 3.2 `apps/worker/src/watch/watch.processor.ts`：`runProjectWatch` 入口读回 `disabledAt` 并早退（写 `watch` 审计 skip），使定时轮询与 hook 唤醒同受闸门约束
- [ ] 3.3 `apps/worker/src/review/timeout.processor.ts`：`review()` 投影加 `p.disabled_at`，在 `!row` 与终态两个早退之后加停用静默早退（不提醒、不升级、不写 escalated 去重行、不改评审状态）
- [ ] 3.4 worker 测试：`watch-scheduler.spec.ts`（对账跳过并撤销停用项目调度）、`watch.processor.spec.ts`（闸门空轮、唤醒路径不产生同步轮次）、`review/timeout.processor.spec.ts`（静默且评审状态不变）

## 4. web 管理端

- [ ] 4.1 `apps/web/src/views/ProjectListView.vue`：已停用项目标注（启用既有 `StatusBadge` 的 `disabled` 样式）+ 默认折叠 + 「显示已停用（N）」切换
- [ ] 4.2 `apps/web/src/views/ProjectDetailView.vue`：管理卡加「停用/恢复」按钮（admin-only，含停用原因输入）+ 已停用横幅；`apps/web/src/api.ts` 补 PATCH helper
- [ ] 4.3 web wiring spec：pin 列表折叠/标注与详情页停用按钮接线（沿用 `project-entry-wiring.spec.ts` 的源码文本断言风格）

## 5. 文档与端到端验证

- [ ] 5.1 `docs/kb-platform/architecture.md`（§4 数据模型 `projects` 行补列说明、迁移数 12→13）与 `docs/kb-platform/user-guide.md` §3.7（管理面停用/恢复操作）
- [ ] 5.2 `docs/kb-platform/software-manual.md` §6.1（产品管理与项目接入补停用）、`docs/kb-platform/deploy.md` 与 `server-deploy-runbook.md`（本轮带 1 个迁移、升级须重跑 migrate）、CLAUDE.md 与 AGENTS.md 速览段
- [ ] 5.3 全量验证：`pnpm test:unit`、`KB_IT=1 pnpm test:int`、`pnpm --filter @kb/web build` 全绿
- [ ] 5.4 端到端走查：admin 停用项目 4/6 → 一个 tick 后不再产生 watch job、hook 唤醒不产生同步、列表标注与折叠正确；三个手动触发端点 409；检索/浏览/问答/MCP 仍可用且 QA `notice` 有停用提示；恢复后一个 tick 内恢复轮询

```

## openspec/changes/project-disable/specs/code-review-workflow/spec.md

- Source: openspec/changes/project-disable/specs/code-review-workflow/spec.md
- Lines: 1-37
- SHA256: bb6c4cf27111e4a17418a43a19fd4ed7b93cc8334682b2c2b821146431074b65

```md
# code-review-workflow Delta

## MODIFIED Requirements

### Requirement: 评审人路由与超时提醒

系统 SHALL 支持项目级评审人设置：**简单名单**（项目默认评审人，多人）与可选的按目录/模块路由规则（pattern → 评审人多人，priority 越小越优先、首条命中规则全员指派且不做并集、未命中回落名单）；设置面 SHALL 对 admin 与该项目名单内的项目管理员开放（名单外用户得到与项目不存在一致的 404）。设置进名单/路由的评审人 SHALL 自动订阅该项目动态（后续提交通知与订阅者同口径）。评审超过配置时限未定稿 SHALL 仅提醒**尚未表态**的被指派评审人（可配置升级；升级 SHALL 提醒 admin 且每笔评审最多一次）；时限与提醒渠道项目级可配。

项目停用后，该项目**已排定的**评审超时提醒与升级 SHALL 静默：SHALL NOT 发出提醒或升级通知。该静默 SHALL NOT 改变任何评审状态——评审的定稿与流转权始终在人手里，停用不代人做决定。

#### Scenario: 路由命中
- **WHEN** 提交仅涉及 `driver/` 目录且存在该目录的路由规则（规则评审人为多人）
- **THEN** 评审指派给该规则指定的全部评审人

#### Scenario: 超时提醒
- **WHEN** 评审 pending/reviewing 超过 24 小时（示例配置）且已有部分评审人表态
- **THEN** 仅未表态的评审人收到提醒通知，已表态者不再被催

#### Scenario: 超时升级
- **WHEN** 评审超过时限仍未定稿触发升级
- **THEN** admin 收到升级提醒（alert 级），且该评审的升级最多发生一次

#### Scenario: 项目管理员维护评审人设置
- **WHEN** 项目管理员在项目详情「评审人设置」中修改默认评审人名单或路由规则
- **THEN** 设置保存后对该项目后续新建评审生效（整体替换语义、校验口径与 admin 一致）

#### Scenario: 评审人自动订阅项目动态
- **WHEN** 评审人被设置进项目默认名单或路由规则
- **THEN** 该评审人自动订阅此项目，后续提交动态通知与订阅者同口径送达

#### Scenario: 停用项目的超时提醒静默
- **WHEN** 已停用项目的某笔待定稿评审到达提醒时限或升级时限
- **THEN** 不产生提醒与升级通知，且该评审状态保持原样（不被自动定稿、否决或关闭）

#### Scenario: 恢复后新排定的超时提醒正常
- **WHEN** 项目恢复后，其后到期的评审提醒时限
- **THEN** 提醒与升级按既有口径正常工作（仅未表态的被指派评审人收到提醒）

```

## openspec/changes/project-disable/specs/commit-watch-notify/spec.md

- Source: openspec/changes/project-disable/specs/commit-watch-notify/spec.md
- Lines: 1-29
- SHA256: 0525beb02aaa4ebd1b15f6a531f21cd7e1a37808e425c9b219c8c57f377cf16d

```md
# commit-watch-notify Delta

## MODIFIED Requirements

### Requirement: 提交轮询监听

系统 SHALL 以 last_synced_rev 为游标定时轮询各项目的 `svn log -r {last+1}:HEAD`（默认间隔 1 分钟、项目级可配），发现新提交后触发同步联动（svn update → 增量索引 → commits 入库）；SHALL 支持配置 post-commit hook webhook 提前唤醒轮询，hook 与轮询并存时以游标去重，不得重复处理或漏处理。

已停用项目 SHALL NOT 参与轮询：调度侧 SHALL NOT 为其建立或保留重复调度；轮询执行入口 SHALL 对已停用项目直接跳过，不执行任何 svn 调用、不推进游标、不产生影响面/通知/评审任务；post-commit hook 唤醒路径 SHALL 与定时轮询同受该闸门约束（唤醒信号被消费但不产生同步轮次）。恢复项目 SHALL 在一个调度对账周期内自动恢复轮询，无需重启 worker 或人工干预。停用与恢复 SHALL NOT 回退或改写 `last_synced_rev`。

#### Scenario: 新提交被发现
- **WHEN** SVN 服务器出现新 revision 且轮询周期到达
- **THEN** 系统拉取该提交元数据入库并触发后续影响面计算与通知

#### Scenario: hook 提前唤醒
- **WHEN** SVN 服务器配置了 post-commit hook 调用平台 webhook
- **THEN** 轮询被提前唤醒立即处理，游标推进后重复调用无副作用（幂等）

#### Scenario: 停用项目停止轮询
- **WHEN** 项目被停用后其轮询周期到达
- **THEN** 不再产生该项目的轮询轮次（无 svn 调用、无游标推进、无下游任务），其上次同步游标保持不变

#### Scenario: 停用项目的 hook 唤醒被闸门拦下
- **WHEN** 已停用项目的 SVN 服务器投递 post-commit hook 唤醒
- **THEN** 不产生任何同步轮次与下游任务，唤醒信号被消费而不残留堆积

#### Scenario: 恢复后自动恢复轮询
- **WHEN** 已停用项目被恢复
- **THEN** 在一个调度对账周期内自动重新纳入轮询（无需重启 worker），停用期间累积的新提交在恢复后按既有批次语义一次性处理

```

## openspec/changes/project-disable/specs/kb-admin-management/spec.md

- Source: openspec/changes/project-disable/specs/kb-admin-management/spec.md
- Lines: 1-87
- SHA256: 871c716a53911f9a77e4dd03077f70cb7eba3c4e9b4e3466b3cfe441038e7d40

[TRUNCATED]

```md
# kb-admin-management Delta

## MODIFIED Requirements

### Requirement: 产品与项目管理

系统 SHALL 提供产品（product）与项目（project）的管理能力：创建/编辑/停用产品（含名称与 kebab-case slug）、在产品下创建/编辑项目（含名称、slug、SVN 地址、可选凭据）；项目创建后 SHALL 落位到 `products/<product-slug>/<project-slug>/` 目录规范。项目编辑面 SHALL 按字段分级：基础设施字段（名称、slug、SVN 地址、凭据）仅 admin 可改；项目级配置字段（watchIntervalSec、quietHours、autoReview、defaultReviewerIds、reviewTimeoutHours、reviewEscalateHours、aiReviewEnabled、aiEngine、llmSummaryEnabled）SHALL 同时对 admin 与该项目名单内的项目管理员开放，字段级钳位与合并语义对所有操作者一致。评审人路由端点（GET/PUT `/admin/projects/:id/review-routes`）SHALL 同为 admin 与项目管理员开放（整体替换语义与校验口径不变）；名单外用户对这些管理动作 SHALL 得到与项目不存在一致的响应。项目创建仍仅 admin。

项目 SHALL 支持**停用与恢复**（可逆操作，非删除）：停用位 SHALL 属上述基础设施字段分级，**仅 admin 可停用/恢复**；停用 SHALL 记录停用时刻，恢复 SHALL 清除该时刻。停用 SHALL NOT 删除项目或其任何历史数据（commits、reviews、sync_events、工作副本均保留），SHALL NOT 改变项目同步状态字段（status/indexStatus）的语义与写入归属，SHALL NOT 阻断项目数据的读取。停用是否生效 SHALL 对管理端可见：停用时刻 SHALL 由项目资源自身的响应字段承载，停用原因 SHALL 可在该项目的同步事件时间线中读到。

#### Scenario: 管理员创建项目
- **WHEN** 管理员填写项目名称 fgv100、选择产品 surveillance、填入 SVN 地址并提交
- **THEN** 系统创建 project 记录，工作目录路径解析为 `products/surveillance/fgv100/`

#### Scenario: slug 规范校验
- **WHEN** 提交的产品或项目 slug 不匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`
- **THEN** 请求被拒绝并返回明确校验错误

#### Scenario: 项目管理员修改配置字段
- **WHEN** 名单内项目管理员对项目 PATCH 仅含 `watchIntervalSec` 与 `aiReviewEnabled`
- **THEN** 字段按既有钳位/合并语义落库并回显生效值，与 admin 操作结果一致

#### Scenario: 项目管理员提交基础设施字段被拒
- **WHEN** 项目管理员对项目 PATCH 含 name、svnUrl、credentials 或 hookToken 任一字段
- **THEN** 请求被拒绝且不产生任何部分更新，配置字段亦不落库

#### Scenario: 名单外用户配置请求同形拦截
- **WHEN** 不在名单中的普通用户对项目 PATCH 任意字段
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」），不泄露项目存在性

#### Scenario: 项目管理员维护评审人路由
- **WHEN** 名单内项目管理员 GET/PUT 该项目的 review-routes（PUT 为整体替换）
- **THEN** 读写语义、校验口径与 admin 完全一致（200 返回规则列表）

#### Scenario: 名单外用户评审人设置同形拦截
- **WHEN** 不在名单中的普通用户调用项目的 review-routes 端点
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」），不产生任何副作用

#### Scenario: 管理员停用停止维护的项目
- **WHEN** 管理员对已停止维护、仍有历史数据的项目提交停用并填写停用原因
- **THEN** 停用时刻落库并在项目详情与列表响应中回显，项目及其历史数据（commits/reviews/sync_events/工作副本）完整保留，停用原因可在该项目的同步事件时间线中读到

#### Scenario: 管理员恢复已停用项目
- **WHEN** 管理员对已停用项目提交恢复
- **THEN** 停用时刻被清除，项目回到停用前的行为（自动轮询与手动触发恢复可用），历史数据与索引不受影响

#### Scenario: 项目管理员停用被拒
- **WHEN** 名单内项目管理员对项目 PATCH 提交停用或恢复字段
- **THEN** 请求被拒绝（403），不产生任何部分更新，同请求内的配置字段亦不落库

#### Scenario: 停用与恢复幂等
- **WHEN** 管理员对已停用项目再次提交停用，或对启用中项目提交恢复
- **THEN** 请求成功且不产生重复副作用，停用时刻保持首次停用时的值不被刷新

### Requirement: 导入触发与同步状态监控

系统 SHALL 允许对项目触发导入（首次 svn checkout，仅 admin）与手动同步（svn update，admin 与该项目名单内的项目管理员均可），并 SHALL 展示每个项目的同步状态（当前 revision、最近同步时间、svn/索引进度、失败原因，来自 sync_events）给 admin 与项目管理员。

已停用项目 SHALL 拒绝一切手动触发（导入、同步、重建索引），一律返回与「项目索引未就绪」同族的冲突状态（409）且不产生任何任务——冲突判定 SHALL NOT 伪装成权限不足（403），因为对 admin 而言该状态同样成立。停用项目的同步状态与历史 SHALL 仍可读。

#### Scenario: 页面触发导入
- **WHEN** 管理员在项目页点击"导入"
- **THEN** 系统入队 svn-sync 任务，任务完成后工作副本与项目索引建成，页面状态更新

#### Scenario: 项目管理员触发同步
- **WHEN** 名单内项目管理员触发该项目同步或重建索引
- **THEN** 系统入队任务并返回受理标识（202），后续流程与 admin 触发一致

#### Scenario: 项目管理员触发导入被拒
- **WHEN** 项目管理员（非 admin）触发首次导入
- **THEN** 请求被拒绝（403），不产生任何任务

#### Scenario: 名单外用户触发同形拦截
- **WHEN** 不在名单中的普通用户触发同步/重建索引或查询同步历史
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」）

#### Scenario: 同步失败可见
- **WHEN** 某项目 svn update 失败（网络/凭据）
- **THEN** 项目状态置为 error，失败详情写入 sync_events 并在管理端可见（admin 与项目管理员），重试按钮可用


```

Full source: openspec/changes/project-disable/specs/kb-admin-management/spec.md
