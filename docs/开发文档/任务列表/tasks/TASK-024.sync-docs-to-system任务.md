# TASK-024 sync-docs-to-system 提案

> 本页是历史归档的登记页；完整原文见 `../res/TASK-024/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-024 |
| 日期 | 2026-10-13 |
| 状态 | 已完成（已归档） |
| 模块 | docs |
| 来源 | `openspec/changes/archive/2026-10-13-sync-docs-to-system` |
| 证据 | `任务列表/res/TASK-024/` |

## 概要

平台经 B/C 迭代与多轮 tweak 后，`docs/kb-platform` 与 CLAUDE.md/AGENTS.md 速览中沉淀了一批**与系统现状矛盾的过期声明**（表数 17 vs 实际 22、迁移 4 vs 实际 12、队列 7 vs 实际 8、`ai_state` 缺 `partial`、「自动评审/AI 初审/评审路由没有管理端 UI」等），且三个已交付功能（历史页「加入评审」、diff 详情页、单文件历史模式）**零文档覆盖**。文档读者（部署者/管理员/用户/后续 agent）此刻拿到的是会误导决策的错误事实。

## 范围

- `architecture.md`：§2.1 七条队列/六组处理器→八条/七组（补 commit-diff）；§2.2 packages/db 17 表/4 迁移→22 表/12 迁移；§4 标题 17→22、补 5 张缺失表（project_user_access / commit_diffs / review_files / review_verdicts / reviewer_subscription_links）、reviews 行 ai_state 补 `partial` 与 `ai_batch` jsonb、迁移列表 0003→0012；§6 七条→八条并补 commit-diff 行
- `user-guide.md`：§3.4/§3.5「admin REST」口径改为项目详情卡片；ai_state 枚举补 `partial`；:115「这些配置目前都没有管理端 UI」收敛为真实仍 REST-only 清单（渠道凭据/静默时段/watch 间隔/hook token）
- `software-manual.md`：§6.7/§6.8 前置条件「仅 API」改卡片入口；§6.8 AI 状态列补「部分完成」
- `ai-engine-setup.md`：§一「项目没有 UI 配置入口（同渠道配置与路由规则）」→ AI 初审卡有 UI、路由规则有评审人设置卡、渠道配置仍 REST-only
- `notify-channels-setup.md`：§二 web 页面列举更新 + 补「订阅页当前仅邮箱输入」口径
- `review-workflow-guide.md`：§2.1 开关入口补项目详情「自动评审」卡片
- 历史页「加入评审／查看评审」按钮（整工程历史开放、200 直返/202 异步两态、单文件历史模式隐藏）
- 「查看 diff」跳转 diff 详情页（左文件树＋右新旧对比，按需落库 commit_diffs、202 轮询），替代旧行内展开描述（software-manual §6.4、user-guide-search-browse §三）
- 单文件历史模式（浏览页文件右上 History 按钮、`?path=` 标签可清除回全项目历史）

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
