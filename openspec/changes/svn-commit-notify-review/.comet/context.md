# Comet Design Handoff

- Change: svn-commit-notify-review
- Phase: design
- Mode: compact
- Context hash: b6f2744de1c4516f10e42863c29922fe66a4999ff919f126e5b82c92c0e35fec

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/svn-commit-notify-review/proposal.md

- Source: openspec/changes/svn-commit-notify-review/proposal.md
- Lines: 1-32
- SHA256: 27eea6e418076e92a96d6453db67507ab10c91c351175a01f14d09323686e3bf

```md
## Why

代码入库后团队感知滞后：新提交无人知晓、评审靠口头安排、改动影响面靠评审人自己翻代码。需要"提交 → 影响面通知 → 在线评审 → 结果回流"的闭环，这是知识库相对普通 CI 通知的独特价值所在（通知自带 CodeGraph 影响面）。

## What Changes

- 提交监听：worker 定时轮询 `svn log`（last_synced_rev 游标推进，默认间隔 1 分钟，可配置）；post-commit hook webhook 作为可选加速（提前唤醒，轮询兜底不漏）
- 同步联动：svn update → 增量索引 → 拉取新提交元数据入 commits 表
- 影响面摘要：对变更文件经 codegraph 计算改动符号与反向调用（getImpactRadius/affected），生成 impact 数据
- 聚合通知：一次同步的多个 revision 聚合为一条；渠道企微自建应用/钉钉/邮件（用户 profile 自选）；按项目/路径订阅过滤；夜间静默（告警除外）
- LLM commit 摘要（可选，内网 LLM，失败降级为原始 message）
- 评审工作流：新提交自动建待评审（可配置仅订阅路径）；diff+行级评论；状态机 pending→reviewing→approved/rejected；按模块目录路由评审人；超时提醒；结果通知提交人
- AI 初审引擎：AIReviewer provider 抽象——默认内网 LLM 单轮 RAG 初审，可配置 Claude Code headless（`claude -p`/Agent SDK，配 codegraph MCP 自主查代码）；初审意见作为预填评论并标注来源；AI 不得变更评审状态

## Capabilities

### New Capabilities
- `commit-watch-notify`: 提交监听与通知——轮询游标推进、hook 可选加速、影响面摘要、聚合通知、路径订阅、夜间静默
- `code-review-workflow`: 评审工作流——自动建评审、diff 行级评论、状态机、评审人路由、超时提醒、结果通知
- `ai-reviewer`: AI 初审——引擎抽象（内网 LLM / Claude Code headless）、预填评论、人工终审必须、AI 无状态变更权

### Modified Capabilities

（无）

## Impact

- worker 新增调度器与三个任务类型（watch/notify/ai-review）；api 新增评审与订阅模块
- 数据模型新增 reviews / review_comments / subscriptions 表，projects 增加 last_synced_rev 与轮询配置
- 依赖 change 2 同步管道与 change 3 的 diff 能力、统一链接格式
- 通知渠道需要企微/钉钉自建应用凭据与 SMTP 配置（管理员配置项）
- Claude Code headless 模式需服务器安装 claude CLI、认证并走代理出网（可选启用）

```

## openspec/changes/svn-commit-notify-review/design.md

- Source: openspec/changes/svn-commit-notify-review/design.md
- Lines: 1-43
- SHA256: 8d2367ec44e09133a6f9f67c4fcbcce11fe2444c9f0f94092251528e8e07f74e

```md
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

```

## openspec/changes/svn-commit-notify-review/tasks.md

- Source: openspec/changes/svn-commit-notify-review/tasks.md
- Lines: 1-36
- SHA256: 3339162eb74c10feb1ac2cc77346971e2137b5378706689d68315ecbde566ca8

```md
## 1. 提交监听

- [ ] 1.1 projects 扩展：last_synced_rev、轮询间隔、自动评审开关；watch 调度器（BullMQ repeatable）+ 游标推进单测
- [ ] 1.2 hook webhook 端点（唤醒信号 + 幂等验证）
- [ ] 1.3 watch 链路串联：svn update → 增量索引 → commits 入库（复用 change 2 管道）

## 2. 影响面

- [ ] 2.1 impact 任务：变更文件+diff 行区间 → codegraph 符号映射 → getImpactRadius/affected 聚合；文件级降级；结果存 commits.impact
- [ ] 2.2 影响面查询 API + 评审页展示组件（符号、调用方、定位链接）

## 3. 通知

- [ ] 3.1 渠道抽象 NotifierChannel + 企微/钉钉/邮件三实现（凭据加密复用）+ 站内信兜底
- [ ] 3.2 聚合渲染（同批 revisions 一条 markdown，含影响面摘要与评审链接）+ 订阅过滤（项目/路径 pattern）+ 夜间静默
- [ ] 3.3 LLM commit 摘要（可选，失败降级原始 message）

## 4. 评审工作流

- [ ] 4.1 数据模型：reviews / review_comments（含 source 字段区分人工/AI）/ subscriptions；路由规则表
- [ ] 4.2 评审状态机服务（pending→reviewing→approved/rejected，权限校验：仅指派人/admin）+ 自动建评审 + 结果通知提交人
- [ ] 4.3 行级评论 API 与前端（复用 diff 组件，评论锚定行）
- [ ] 4.4 路由规则引擎（pattern→评审人）+ 超时提醒（delayed job，可升级）
- [ ] 4.5 前端：评审列表/详情页、订阅设置页、通知中心

## 5. AI 初审

- [ ] 5.1 AIReviewer provider 接口 + llm-rag 实现（diff+impact+buildContext，8k 预算，结构化 Finding）
- [ ] 5.2 claude-headless 实现（claude -p --output-format json + codegraph MCP + 代理/认证配置化）+ 健康检查与自动回退
- [ ] 5.3 AI 意见落 review_comments（source=ai，引擎名标注）；AI 无状态变更权的权限测试

## 6. 验证与收尾

- [ ] 6.1 集成测试：svnadmin 临时仓库模拟多提交（hook+轮询两路）→ 聚合通知 → 评审闭环 → 超时提醒
- [ ] 6.2 FGV100 真实提交全闭环实测（含 AI 初审两种引擎各一次）
- [ ] 6.3 文档：评审流程指南、通知配置手册（企微/钉钉/邮件）、AI 引擎配置与边界说明

```

## openspec/changes/svn-commit-notify-review/specs/ai-reviewer/spec.md

- Source: openspec/changes/svn-commit-notify-review/specs/ai-reviewer/spec.md
- Lines: 1-23
- SHA256: fdd9a2fad185bf52590583f3904a2da1a41d8f578774e9ca9ffb4f9ac0cb2edc

```md
## ADDED Requirements

### Requirement: AI 初审引擎抽象
系统 SHALL 定义 AIReviewer provider 接口（输入：diff、影响面、相关源码上下文；输出：结构化初审意见列表），至少提供两个实现：内网 LLM（默认，单轮 RAG）与 Claude Code headless（可选，`claude -p` 或 Agent SDK，配置 codegraph MCP 使其可自主查代码）；引擎选择 SHALL 为平台配置项，Claude headless 模式 SHALL 明确标注其出网代理与认证前置。

#### Scenario: 默认引擎初审
- **WHEN** 新评审创建且启用 AI 初审
- **THEN** 内网 LLM 引擎产出结构化意见（问题点/建议/置信标注），挂到评审页

#### Scenario: 切换 headless 引擎
- **WHEN** 管理员配置引擎为 claude-headless 并完成代理/认证配置
- **THEN** 初审由 Claude Code 以 codegraph MCP 自主检索代码后产出，页面上标注引擎来源

### Requirement: AI 意见的边界
AI 初审意见 SHALL 以预填评论形式呈现并显著标注"AI 生成（引擎名）"；AI SHALL NOT 变更评审状态（approve/reject 仅限人工）；初审失败或超时 SHALL 降级为"无 AI 意见"，不阻塞评审流程。

#### Scenario: AI 无状态变更权
- **WHEN** AI 初审完成
- **THEN** 评审状态保持 pending，等待人工终审

#### Scenario: 引擎故障降级
- **WHEN** LLM 服务或 claude CLI 不可用
- **THEN** 评审正常创建与流转，页面标注"AI 初审不可用"，管理员收到告警

```

## openspec/changes/svn-commit-notify-review/specs/code-review-workflow/spec.md

- Source: openspec/changes/svn-commit-notify-review/specs/code-review-workflow/spec.md
- Lines: 1-30
- SHA256: dd1660461a4da021a3df11fae388fcd0e0c623dbf4d36cfac6870b8388a3c0db

```md
## ADDED Requirements

### Requirement: 评审创建与状态机
新提交 SHALL 按项目配置自动创建评审（状态 pending），评审状态机为 pending → reviewing → approved / rejected；状态流转 SHALL 仅由被指派评审人（或 admin）操作；评审完成 SHALL 通知提交人结果。

#### Scenario: 自动建评审
- **WHEN** 项目开启"自动评审"且新提交到达
- **THEN** 创建 pending 评审并按路由规则指派评审人，评审人收到指派通知

#### Scenario: 状态流转
- **WHEN** 评审人对 pending 评审添加评论并点击"通过"
- **THEN** 状态经 reviewing 变为 approved，提交人收到结果通知

### Requirement: 行级评论与 diff 视图
评审页 SHALL 展示提交 diff（复用 change 3 的 diff 组件与统一链接格式），支持对具体文件具体行添加评论；评论 SHALL 记录作者与时间。

#### Scenario: 行级评论
- **WHEN** 评审人点击 diff 中某行并输入评论
- **THEN** 评论锚定到该行，其他评审人可见并回复

### Requirement: 评审人路由与超时提醒
系统 SHALL 支持按目录/模块配置评审人路由规则（pattern → 评审人/组）；评审超过配置时限未完成 SHALL 发送提醒（可配置升级），时限与提醒渠道项目级可配。

#### Scenario: 路由命中
- **WHEN** 提交仅涉及 `driver/` 目录且存在该目录的路由规则
- **THEN** 评审指派给规则指定的评审人

#### Scenario: 超时提醒
- **WHEN** 评审 pending 超过 24 小时（示例配置）
- **THEN** 评审人收到提醒通知

```

## openspec/changes/svn-commit-notify-review/specs/commit-watch-notify/spec.md

- Source: openspec/changes/svn-commit-notify-review/specs/commit-watch-notify/spec.md
- Lines: 1-34
- SHA256: f35aafec8ce8b6f8cd86cadbad84663e2d2284e9488bcbc052135538af41b76c

```md
## ADDED Requirements

### Requirement: 提交轮询监听
系统 SHALL 以 last_synced_rev 为游标定时轮询各项目的 `svn log -r {last+1}:HEAD`（默认间隔 1 分钟、项目级可配），发现新提交后触发同步联动（svn update → 增量索引 → commits 入库）；SHALL 支持配置 post-commit hook webhook 提前唤醒轮询，hook 与轮询并存时以游标去重，不得重复处理或漏处理。

#### Scenario: 新提交被发现
- **WHEN** SVN 服务器出现新 revision 且轮询周期到达
- **THEN** 系统拉取该提交元数据入库并触发后续影响面计算与通知

#### Scenario: hook 提前唤醒
- **WHEN** SVN 服务器配置了 post-commit hook 调用平台 webhook
- **THEN** 轮询被提前唤醒立即处理，游标推进后重复调用无副作用（幂等）

### Requirement: 影响面摘要
对新提交，系统 SHALL 基于变更文件与 diff 行区间计算影响面：变更文件内涉及的符号、各符号的调用者（模块/文件），经 codegraph（getImpactRadius/affected）得出；行号映射失败 SHALL 降级为文件级影响（该文件全部符号）；结果存 commits.impact 并渲染进通知与评审页。

#### Scenario: 通知携带影响面
- **WHEN** 订阅者收到新提交通知
- **THEN** 通知包含改动符号清单与主要调用方（点击可跳评审页查看完整 impact）

#### Scenario: 降级
- **WHEN** diff 行区间无法映射到符号
- **THEN** 影响面降级为文件级清单，标注"文件级"

### Requirement: 聚合通知与订阅
通知 SHALL 按同步批次聚合（一次同步的多个 revision 合并为一条消息）、按订阅过滤（项目级 + 路径 pattern）；渠道支持企微自建应用/钉钉/邮件，用户在 profile 自选；SHALL 支持夜间静默时段（同步失败告警不受静默限制）；LLM commit 摘要失败时降级为原始 message。

#### Scenario: 聚合防轰炸
- **WHEN** 一次同步拉到 5 个新 revision
- **THEN** 订阅者只收到一条聚合通知，包含 5 个 revision 概要

#### Scenario: 路径订阅
- **WHEN** 用户仅订阅 fgv100 项目的 `app/video/` 路径
- **THEN** 其他路径的提交不通知该用户

```
