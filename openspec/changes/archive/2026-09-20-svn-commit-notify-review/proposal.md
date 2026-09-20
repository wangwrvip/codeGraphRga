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
