# Outcome

管理员在通知中心看到「评审报告邮件未发出」的兜底通知时，可以直接点「重发」把同一封邮件按原收件地址、原正文与原链接再次投递，不必等下一次评审终态或人工登录服务器处理。

# Scope

- 通知中心：可重发的兜底通知行显示「重发」按钮；点击后提交重发并给出反馈。
- API：新增重发接口；通知列表只返回 `canResend` 布尔，不返回载荷内容。
- 数据：兜底通知写入时保存结构化邮件载荷；存量通知按正文解析兼容。
- worker：复用既有邮件直发链路；成功后回写发起行，失败沿用现有兜底通知。
- 测试与文档。

## 目录结构

### 新建

- `docs/comet/changes/notification-resend-email/specs/notification-resend-email/spec.md`（完整目标规格）
- `packages/db/src/migrations/1760000000022-NotificationResendPayload.ts`
- `packages/shared/src/notify/resend.ts`（载荷类型与旧通知解析纯函数）
- 相关单测

### 修改

- `packages/db/src/data-source.ts`、`packages/db/src/entities/notification.entity.ts`
- `packages/shared/src/notify/inbox.ts`、`packages/shared/src/dto.ts`、`packages/shared/src/index.ts`
- `apps/worker/src/notify/notify.processor.ts`
- `apps/api/src/notifications/notifications-center.controller.ts`、`notifications.service.ts`、`notifications.module.ts`
- `apps/web/src/api.ts`、`apps/web/src/views/NotificationsView.vue`
- `docs/kb-platform/review-workflow-guide.md`、`docs/kb-platform/server-deploy-runbook.md`

### 删除

无。

### 明确不建

- 不做重发历史列表、逐行重发状态追踪。
- 不支持修改收件地址或正文后重发。
- 不改变自动重试次数（仍为 3 次）。

# Non-goals

- 不改变邮件内容、收件人推导规则、评审结果报告格式。
- 不改变站内信「永远写入」的纪律。
- 不新增环境变量。
- 不开放普通用户对通知的重发能力。
- 不为批次/指派/转派/超时提醒等其它通知保存重发载荷。

# Acceptance examples

- 评审报告邮件失败 → admin 收到「评审报告邮件未发出：…」通知；该行显示「重发」按钮。
- 点击「重发」→ 接口 202；worker 收到原地址、原标题、六行正文与 token 链接并尝试发送；成功写 `notify/ok`，该行正文出现「（已重发成功）」，再次重发不重复追加。
- 重发失败 → 原行不变；新增一条 admin 兜底通知（同样可重发），并写 `notify/error`。
- 非 admin 调用重发接口 → 403；重发他人的通知 → 404。
- 无载荷且无法按旧格式解析的通知 → 不显示按钮；直接调用接口 → 409。
- 旧通知正文含完整 `查看详情：http…?token=kbr_<43 位>` → 显示按钮并可重发；链接被截断或缺失 → 不显示。
- 通知列表响应只有 `canResend` 布尔，不含载荷、收件地址或 token。
- 其它类型通知（批次/指派/转派/超时提醒）不显示重发按钮。

# Constraints and invariants

- 重发载荷只存服务端；列表只暴露 `canResend`。
- 新通知保存的结构化载荷：`{kind:'email', address, title, body, url?}`；`body` 为完整六行报告，`url` 为带 token 的查看链接。
- 旧通知不做数据回填，按固定标题/正文格式解析；解析失败即不可重发，不影响其它功能。
- 重发原样使用载荷（原地址、原正文、原链接）；不重新渲染、不重新生成 token。
- 只有通知行所属的 admin 本人可以重发；接口以 `req.session.userId` 校验归属。
- 重发失败沿用现有 admin 兜底通知链路；成功在发起行正文追加「（已重发成功）」且不重复追加。
- 不新增环境变量；不改变自动重试次数与兜底通知触发条件。

## 仓库事实（已调查）

- `notifications` 表字段：`user_id/project_id/title/body/link/level/read_at/created_at`，没有保存渠道载荷的列；正文写入时截断到 1000 字。
- 评审报告邮件失败路径：worker `notifyEmail` 重试 3 次后调用 `reportEmailFallback`，给全部 admin 写站内信「评审报告邮件未发出：…」，正文含收件地址、失败原因、报告正文与带 token 的查看链接，并写 `notify/error` 审计。
- 通知中心：`GET /notifications` 只读列表；`POST /notifications/:id/read`、`POST /notifications/read-all`；无写操作按钮。
- api 侧没有现成的 `QUEUE_NOTIFY` 生产者可直接复用；`ReviewsModule` 自持 `Queue<NotifyJobData>`（含 fail-fast Redis 探针的实现可参照）。
- `NotifyJobData.email` 已支持 `{address,title,body,url}` 任意地址直发；worker `dispatchNotifyJob` 的 email 分支只校验载荷，不要求 revisions 有内容。
- `writeInboxToAdmins` 在 `@kb/shared`，api 与 worker 共用；新增可选载荷参数可保持所有既有调用不变。

# Decisions

- D1（Q1，已确认）：重发按钮**只覆盖「评审报告邮件未发出」这类 admin 兜底通知**；其它通知不显示按钮、不保存载荷。
- D2（Q2，已确认）：**原样重发**——原收件地址、原六行正文、原 token 链接；不重新生成报告或 token。
- D3（Q3，已确认）：重发失败沿用现有兜底链路，**再写一条 admin 兜底通知**；成功只写 `notify/ok` 审计。
- D4（Q4，已确认）：重发成功后，在**发起重发的那条通知正文**追加「（已重发成功）」；只改发起人自己那一行，重复重发不重复追加。
- D5（Q5，已确认）：**旧通知也支持**——正文里能解析出完整收件地址/报告/`token=kbr_` 链接时按正文重发；解析失败则不显示按钮。

# Open questions

无。

# Verification expectations

- 单测：旧通知解析（完整/截断/非兜底）；重发接口权限与载荷校验；列表 `canResend` 映射；worker 成功回写不重复、失败新增兜底。
- 集成测试：兜底通知写入带载荷；重发接口入队正确 email 载荷与 `resendOf`；列表不返回载荷。
- 前端：按钮显隐、请求期禁用、提交后刷新、列表不泄露载荷。
- 回归：现有通知中心读取/已读、评审报告邮件首次发送与兜底行为不变。
