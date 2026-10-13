# sync-docs-to-system 提案

## Why

平台经 B/C 迭代与多轮 tweak 后，`docs/kb-platform` 与 CLAUDE.md/AGENTS.md 速览中沉淀了一批**与系统现状矛盾的过期声明**（表数 17 vs 实际 22、迁移 4 vs 实际 11、队列 7 vs 实际 8、`ai_state` 缺 `partial`、「自动评审/AI 初审/评审路由没有管理端 UI」等），且三个已交付功能（历史页「加入评审」、diff 详情页、单文件历史模式）**零文档覆盖**。文档读者（部署者/管理员/用户/后续 agent）此刻拿到的是会误导决策的错误事实。

## What Changes

纯文档修订，**零代码、零测试、零 compose、零迁移**。三类修订：

1. **过期声明修正**（与现状矛盾处就地改写）：
   - `architecture.md`：§2.1 七条队列/六组处理器→八条/七组（补 commit-diff）；§2.2 packages/db 17 表/4 迁移→22 表/12 迁移；§4 标题 17→22、补 5 张缺失表（project_user_access / commit_diffs / review_files / review_verdicts / reviewer_subscription_links）、reviews 行 ai_state 补 `partial` 与 `ai_batch` jsonb、迁移列表 0003→0012；§6 七条→八条并补 commit-diff 行
   - `user-guide.md`：§3.4/§3.5「admin REST」口径改为项目详情卡片；ai_state 枚举补 `partial`；:115「这些配置目前都没有管理端 UI」收敛为真实仍 REST-only 清单（渠道凭据/静默时段/watch 间隔/hook token）
   - `software-manual.md`：§6.7/§6.8 前置条件「仅 API」改卡片入口；§6.8 AI 状态列补「部分完成」
   - `ai-engine-setup.md`：§一「项目没有 UI 配置入口（同渠道配置与路由规则）」→ AI 初审卡有 UI、路由规则有评审人设置卡、渠道配置仍 REST-only
   - `notify-channels-setup.md`：§二 web 页面列举更新 + 补「订阅页当前仅邮箱输入」口径
   - `review-workflow-guide.md`：§2.1 开关入口补项目详情「自动评审」卡片
2. **缺失功能覆盖**（新增段落，不改既有结构）：
   - 历史页「加入评审／查看评审」按钮（整工程历史开放、200 直返/202 异步两态、单文件历史模式隐藏）
   - 「查看 diff」跳转 diff 详情页（左文件树＋右新旧对比，按需落库 commit_diffs、202 轮询），替代旧行内展开描述（software-manual §6.4、user-guide-search-browse §三）
   - 单文件历史模式（浏览页文件右上 History 按钮、`?path=` 标签可清除回全项目历史）
3. **仓库速览行修正**：CLAUDE.md 与 AGENTS.md 的「后两者 `@Roles('admin')` 且暂无管理端 UI」→ review-routes 已有「评审人设置」卡片且已放行项目管理员；渠道配置仍 REST-only。

## Capabilities

### New Capabilities

（无——本变更不引入任何新能力，纯文档同步）

### Modified Capabilities

（无——不改变任何能力的验收场景；文档准确性不构成 spec 行为变更）

## Impact

- 文件面：`docs/kb-platform/` 7 篇（architecture / user-guide / software-manual / user-guide-search-browse / ai-engine-setup / notify-channels-setup / review-workflow-guide）+ `CLAUDE.md` + `AGENTS.md`，共 9 文件
- 不触碰：`apps/`、`packages/`、`ops/`、任何测试与迁移
- 审计确认**无需改**：deploy.md（8 个 compose 插值基础设施变量已由 runbook/.env.example 覆盖）、qa-guide、mcp-access-setup、pat-management、project-access-guide、logging.md、server-deploy-runbook.md、e2e-*.md（历史测试记录不重写）
- 事实基准（2026-10-13 采集）：DB 22 张业务表、`packages/db/src/migrations/` 12 个迁移文件（0000–0010＋0012，无 0011）、8 条 BullMQ 队列常量、compose 41 个 `KB_*`、web 项目详情页五张管理卡
- 后续动作（不在本 change 文件面）：归档后 1012 deploy bundle 因 docs 变更需重打
