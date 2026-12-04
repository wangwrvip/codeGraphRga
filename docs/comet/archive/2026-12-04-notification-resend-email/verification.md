---
generated_from_state_version: 11
---

# 验证

## 当前结果

- 结果: **已归档**
- 验证情况: **已完成检查，验证结果已确认**
- 目标周期: 1
- 迭代: 2
- 验证器尝试次数: 1
- 完成时间: 2026-12-04T04:10:55.356Z
- 摘要: 独立复核通过：A1–A8 均有代码与测试证据，A4/A5/A6/A7 由真实 HTTP + 真实 PG + 真实守卫的集成用例实际执行；全量单测 1694 项、集成 10 项、全仓构建均通过，无阻断问题。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | 评审报告邮件失败 → admin 收到「评审报告邮件未发出：…」通知；该行显示「重发」按钮。 | worker 兜底写入携带结构化载荷；列表 canResend=true；resendVisible(row,isAdmin) 纯函数 + 4 条显隐断言；集成用例以带载荷行验证 canResend。 |
| A2 | passed | brief.md | 点击「重发」→ 接口 202；worker 收到原地址、原标题、六行正文与 token 链接并尝试发送；成功写 `notify/ok`，该行正文出现「（已重发成功）」，再次重发不重复追加。 | 集成用例实测 202/{queued:true}，仅 spy Queue.add，断言 job 精确含 projectId/revisions:[]/resendOf/email{address,title,body,url}；worker 成功写 notify/ok，回写以 position 守卫幂等。 |
| A3 | passed | brief.md | 重发失败 → 原行不变；新增一条 admin 兜底通知（同样可重发），并写 `notify/error`。 | 失败分支复用 reportEmailFallback（新兜底同样带载荷，写 notify/error），成功标记只在成功分支；单测断言失败时 noteUpdates 为空且新增 1 条 admin 通知。 |
| A4 | passed | brief.md | 非 admin 调用重发接口 → 403；重发他人的通知 → 404。 | 集成用例在真实 RolesGuard 下实测：普通 user 403、另一 admin 重发他人行 404、不存在 404；服务层 WHERE id AND user_id。 |
| A5 | passed | brief.md | 无载荷且无法按旧格式解析的通知 → 不显示按钮；直接调用接口 → 409。 | 集成用例实测无载荷普通通知 canResend=false 且直接调用 409；解析函数对缺失/截断/错误标题/空字段均返回 null。 |
| A6 | passed | brief.md | 旧通知正文含完整 `查看详情：http…?token=kbr_<43 位>` → 显示按钮并可重发；链接被截断或缺失 → 不显示。 | 集成用例以旧格式正文实测 202，入队 email 精确为解析出的地址/标题（剥前缀）/正文/链接；正则要求完整 kbr_+43 位，截断/缺失为 null。 |
| A7 | passed | brief.md | 通知列表响应只有 `canResend` 布尔，不含载荷、收件地址或 token。 | 集成断言响应行键集合恰含 canResend，序列化响应不含 resend_payload 与结构化载荷地址；SQL 只取布尔、实体 select:false。既有 legacy 正文仍含地址/token（变更前既有行为）。 |
| A8 | passed | brief.md | 其它类型通知（批次/指派/转派/超时提醒）不显示重发按钮。 | 全仓仅 reportEmailFallback 传第 7 参；集成/单测均验证普通通知 canResend=false；resendVisible 对 canResend=false 两种角色组合均为 false。 |

## 检查

_没有记录 Runtime 检查。_

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- pnpm test:unit: passed — 153 个文件、1694 项通过（新增 resendVisible 显隐 4 项）
- KB_IT=1 vitest run apps/api/test/notifications-center.int.spec.ts: passed — 10 项通过：列表形状/分页/已读/越权 + 新增重发 202/403/404/409/载荷不泄露
- pnpm -r build: passed — 全部 workspace 构建成功（含 vue-tsc）
- pnpm migrate: passed — 1760000000022-NotificationResendPayload 已应用（resend_payload JSONB）
- 已知限制: 未重建容器做浏览器级 UI 验证；按钮显隐由纯函数单测 + 代码审阅覆盖。
- 已知限制: 旧兜底通知正文本身含收件地址与 token 链接（既有行为，admin 转达所需）；列表不新增载荷字段。
- 已知限制: 并发重复点击的幂等依赖 UPDATE ... position(...) 守卫；已有单测参数断言与只读 SQL 语义验证，未做真实并发压测。

## 阻塞项

_无。_

## 风险与跳过的工作

- canResend 只判 resend_payload IS NOT NULL，不校验 JSON 结构；手工写坏载荷会显示按钮但点击后 409（正常写入路径不会产生，低风险）。
- 旧通知标题被 200 字截断时，legacy 重发的邮件标题为截断版（极端场景，低风险）。
- 并发重复点击的幂等依赖 UPDATE ... position(...) 守卫（行锁 + 单测参数断言），未做真实并发压测。
- 工作树混入与本 change 无关的未提交改动（ops/docker-compose.yml DNS、.gitignore 重排、runbook 既有段落），提交时应分离。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | recovery | — | Observed implementation write before apps/web/src/views/notification-list.ts | 2026-12-04T04:00:24.987Z |
| 1 | 2 | 1 | pass | — | 独立复核通过：A1–A8 均有代码与测试证据，A4/A5/A6/A7 由真实 HTTP + 真实 PG + 真实守卫的集成用例实际执行；全量单测 1694 项、集成 10 项、全仓构建均通过，无阻断问题。 | 2026-12-04T04:10:55.356Z |



## 结论

独立复核通过：A1–A8 均有代码与测试证据，A4/A5/A6/A7 由真实 HTTP + 真实 PG + 真实守卫的集成用例实际执行；全量单测 1694 项、集成 10 项、全仓构建均通过，无阻断问题。
