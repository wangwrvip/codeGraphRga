# Brainstorm Summary

- Change: svn-commit-notify-review
- Date: 2026-09-18

## 确认的技术方案

用户于 2026-09-18 确认按以下方案推进（详见 `docs/superpowers/specs/2026-09-18-svn-commit-notify-review-design.md`）：

1. **提交监听**：BullMQ repeatable job 每项目一个（间隔项目级可配，默认 60s）；`projects.last_synced_rev` 为唯一游标事实源；一次 watch = `svn log -r {last+1}:HEAD` → 复用 change 2 管道（update → 增量 index → commits upsert）→ 推进游标。hook webhook `POST /hooks/svn/:projectId` 只写 Redis 唤醒键触发即时 poll，不碰业务；漏由轮询兜底、重由游标去重。
2. **影响面**：串在 sync 之后的独立 worker 任务，失败只降通知质量不阻断数据；diff 行区间 → codegraph 符号表映射 → 调用方聚合；映射失败降级为文件级并标 `level: 'file'`；存 `commits.impact` jsonb。
3. **通知**：`NotifierChannel` 抽象 + wecom/dingtalk/email 三实现；**每项目一份凭据**（新表 `notification_channels`，加密三元组，管理端维护、API 只回掩码、仅 worker 解密）；按同步批次聚合一条 markdown；订阅 = 项目 + 路径 glob；夜间静默（告警豁免）；站内信兜底。
4. **评审工作流**：新表 `reviews` / `review_comments`（`source: human|ai` + `engine`）/ `subscriptions` / `review_routes`；状态机 pending→reviewing→approved/rejected，仅指派人或 admin 可流转；超时用 BullMQ delayed job。
5. **AI 初审**：`AIReviewer.review() → Finding[]`；llm-rag 为默认引擎，claude-headless 为可选引擎；Findings 写成标注「AI 生成（引擎名）」的预填评论；AI 无状态变更权；失败降级「无 AI 意见」。

## 已确认约束（用户明确决定）

1. **通知渠道仅企微 / 钉钉 / 邮件**；微信（个人号）本期不做，用户 2026-09-18 明确「后续有需要微信再说」。渠道抽象保留扩展点。
2. **渠道凭据每项目独立配置**（非平台级）。
3. **可配置不固定**：渠道类型/凭据/间隔/静默时段/评审路由/AI 引擎均为运行时可配置项，不写死、不绑单一厂商。
4. **AI 初审两个引擎都实现**，headless **只做冒烟验证**，不进集成主链路。
5. **LLM 端点实测事实**（勿凭想象改写）：OpenAI 兼容根 `{KB_LLM_BASE_URL}/v1`；**必须带 `x-opencode-session` UUID 头**否则 400；直连无需代理；`deepseek-v4.1-flash` 为**推理模型**（先 `reasoning_content` 后 `content`，reasoning 吃 max_tokens 预算）；当前为公网端点，用户知情同意，但端点必须可配置。

## 关键取舍与风险

- 轮询风暴（项目多、间隔短）→ 项目级间隔 + 全局并发上限；`svn log` 增量只拉元数据。
- 影响面误报（宏/生成代码）→ 标注置信与 level；评审人反馈通道。
- LLM 出网 → 端点可配置以便换内网；当前公网端点已获知情同意。
- claude-headless 仅冒烟 → 记为已知限制。
- **未决**：任务 6.2「FGV100 真实提交」与 `CLAUDE.md` 的 products/ 只读规则冲突，执行方式（谁执行 / 提交什么）到该任务时再与用户敲定。

## 测试策略

- **单测**：游标推进幂等、glob 路由/订阅匹配、静默时段判定、通知聚合渲染、评审权限矩阵、impact 行→符号映射与降级、渠道渲染（fake channel）、LLM 响应解析（含 `reasoning_content` 单独字段）。
- **集成**（svnadmin 临时仓库）：hook + 轮询两路 → 聚合一条通知 → 自动建评审 → 权限校验 → 行级评论 → 超时提醒 → llm-rag 真实一次 + 失败降级。
- **E2E**：真实 FGV100 一次提交全闭环（执行方式未决）+ claude-headless 冒烟一次。

## Spec Patch

**无**。微信/webhook 渠道已确认不做，delta spec 范围不变；设计未发现需要补写的验收场景。
