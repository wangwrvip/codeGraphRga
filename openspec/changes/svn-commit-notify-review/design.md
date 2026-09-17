## Context

平台已具备同步管道（change 2）、检索与 diff 能力（change 3）。本 change 打通"提交感知 → 影响面 → 通知 → 评审 → 回流"。平台级决策（轮询默认+hook 加速、三渠道通知、AI 初审引擎抽象含 Claude Code headless 可选）已在 brainstorming 定案，批量清单为准。

## Goals / Non-Goals

**Goals:**
- 1 分钟级提交感知（轮询自足，hook 可选加速）
- 通知自带影响面（知识库核心差异化价值）
- 评审闭环：自动建评、行级评论、路由、超时、结果回流
- AI 初审双层引擎（内网 LLM 默认 / Claude headless 可选），人工终审不可替代

**Non-Goals:**
- AI 问答与 MCP（change 5）
- 评审与外部系统（Jira 等）联动
- 代码修改类操作（平台对产品代码只读不变）

## Decisions

1. **游标轮询为唯一事实源**：watch 任务读 `svn log -r {last+1}:HEAD`，hook webhook 只做"唤醒信号"（写 Redis 触发即时 poll），幂等由游标保证——不引入事件双路径的漏/重风险。
2. **影响面计算独立成 worker 任务**：impact 任务串在 watch 之后（update→index→impact→notify），失败只影响通知质量不阻断数据；行区间→符号映射用 codegraph 文件符号表，映射失败文件级降级。
3. **通知聚合单位 = 同步批次**：一次 watch 产生的 revisions 聚合一条 markdown；渠道抽象 NotifierChannel（wecom/dingtalk/email），用户级选择；静默时段只作用于"新提交"类，告警类不受限。
4. **评审路由声明式配置**：项目级 JSON 规则 `[{"pattern": "driver/**", "reviewers": ["u1"]}]`，命中即指派，未命中走项目默认评审人；存 PG 由管理端维护。
5. **AIReviewer provider 接口**：`review(diff, impact, context) → Finding[]`（结构化：位置/严重度/建议/依据）。实现一 `llm-rag`（内网 OpenAI 兼容接口，上下文=diff+impact+buildContext 源码片段，8k 预算）；实现二 `claude-headless`（`claude -p --output-format json`，MCP 配 codegraph 指向项目索引，代理用 192.168.50.32:7890）。Findings 以 AI 标注评论写入 review_comments（source 字段区分）。
6. **超时提醒用 BullMQ delayed job**：评审创建时投递延迟任务（时限可配），完成评审则取消；提醒后可再调度升级。

## Risks / Trade-offs

- [轮询风暴（项目多、间隔短）] → 间隔项目级可配 + 全局并发上限；svn log 增量极轻（只拉元数据）。
- [影响面误报（宏/生成代码）] → Finding 与 impact 均标注置信/来源；评审人反馈通道（点"不准"）回流改进规则。
- [企微/钉钉自建应用审核与凭据管理] → 渠道配置加密复用凭据模块；未配置渠道时通知降级站内信（页面内通知中心）。
- [claude CLI 认证过期] → headless 引擎健康检查任务，异常即告警+自动切回默认引擎。
- [LLM 摘要质量差误导评审] → 摘要仅作参考展示，明确标注 AI 生成；可项目级关闭。

## Migration Plan

1. watch 调度器 + 游标推进 + hook webhook 端点（幂等）
2. impact 任务（codegraph 影响面 + 降级链）+ commits.impact 落库
3. 通知：渠道抽象、聚合渲染、订阅过滤、静默时段、站内信兜底
4. 评审数据模型 + 状态机 + 行级评论 + 路由规则 + 超时提醒
5. AIReviewer 双引擎 + AI 评论标注 + 健康检查降级
6. 前端：评审页（diff+评论+状态操作）、订阅设置、通知中心
7. FGV100 实测全闭环（真提交通知→评审→AI 初审→结果回流）
