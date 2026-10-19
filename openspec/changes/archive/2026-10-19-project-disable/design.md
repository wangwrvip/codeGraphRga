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

手动触发  POST …/import|sync|reindex ─▶ 409（冲突族，非 403）
          GET …/events               ─▶ 仍可读
评审超时  TimeoutProcessor.run ─▶ 投影 disabled_at ⇒ 静默早退（不改评审状态）

恢复  disabled_at = NULL ─▶ 一个 tick 内 reconcileAll 重建调度，轮询自动恢复
```

## Risks / Trade-offs

- **停用与在途同步撞车** → 闸门在轮次入口而非轮次内部，已在跑的那一轮会跑完（含其下游影响面/通知/评审）。可接受：停用不是中断，打断在途一轮更危险；停用不写 `status`/`errorMsg`，`reconcileStaleSyncing` 与租约接管照旧收尾。
- **停用项目可能长期保留 `status='syncing'`**（停用时恰在同步）→ 不修：该列归管道，停用不越权改写；列表页以停用标记为主视觉。
- **恢复不跳过停用期间的提交** → `last_synced_rev` 不动，恢复后第一轮把停用期间全部提交当一个批次处理，影响面/通知/评审一次性涌出。语义正确（那些提交确实发生过），但须写进文档；长期停用后恢复的批次会很大（受既有批次语义约束）。
- **web 列表默认折叠已停用项目可能被误读成「项目被删了」** → 折叠开关显式标注数量（「已停用 N 个」），详情页与停用/恢复按钮始终可见。
- **新审计 kind 的展示端** → 已知 kind 无 CHECK；展示层按透传处理、不枚举 kind，故新增成员不需要前端改动。

## Migration Plan

1. 迁移 `1760000000013-ProjectDisable`：`ALTER TABLE projects ADD COLUMN disabled_at TIMESTAMPTZ`（additive nullable），down 为 `DROP COLUMN IF EXISTS`；类名 `ProjectDisable1760000000013`，注册进 `packages/db/src/data-source.ts` 的 `migrations` 数组（import + 数组项两处）。
2. 部署沿用既定顺序：load 新镜像 → `pnpm migrate` → up 服务。本轮带 1 个迁移，漏跑 migrate 会让 PATCH 停用报「列不存在」。
3. 存量数据零处理：所有既有项目 `disabled_at` 为 NULL = 启用中，行为与升级前完全一致。
4. 回滚：回滚镜像 + 跑 down 迁移。旧代码不读该列，故回滚不会留下半停用状态；但停用项目会**恢复**轮询——回滚前应先恢复项目，或明确接受该行为。
5. 无新增环境变量 ⇒ compose 白名单无需变更。

## Open Questions

- PATCH 字段形态：布尔开关（true/false → 服务端置 `now()` / 清 NULL）vs 直接收时间戳。倾向布尔（UI 是开关，时刻由服务端取，避免客户端时钟污染）。
- 停用闸门的审计取值：复用 `phase:'skip'` + `skip:'disabled'`（与既有 skip 口径一致）vs 新 phase。倾向复用。
- 停用原因的长度与校验：倾向 ≤200 字符（仅进审计 detail，不入列）。
- web 列表默认折叠 vs 默认展开加标注（涉及用户习惯）。
- QA `notice` 新 `kind` 的命名（避免与既有 `stripped-sentence` 混淆）与文案是否额外提示「索引已冻结」。
