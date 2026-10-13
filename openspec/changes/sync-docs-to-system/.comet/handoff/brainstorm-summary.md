# Brainstorm Summary

- Change: sync-docs-to-system
- Date: 2026-10-13

## 确认的技术方案

- 9 文件纯文档零代码：docs/kb-platform 7 篇（architecture/user-guide/software-manual/user-guide-search-browse/ai-engine-setup/notify-channels-setup/review-workflow-guide）+ CLAUDE.md + AGENTS.md
- REST 口径改写规则：只删排他性声明（「仅 API」「没有 UI 配置入口」「暂无管理端 UI」），保留 REST 端点等效说明（卡片与 REST 是同一后端两个面）；user-guide:115 收敛为真实 REST-only 清单（渠道凭据/静默时段/watch 间隔/hook token）
- 三层落点分工（每功能写一次、深度不同、互链不复制）：manual=操作步骤、search-browse=用户视角、review-workflow-guide=语义边界（加入评审两态 200/202、单文件模式不提供、与自动评审同款 worker 流程含 AI）
- architecture §4 五表落位：project_user_access→产品与项目域、commit_diffs→同步与审计域、review_files/review_verdicts/reviewer_subscription_links→评审域；行文从实体头注释提炼；reviews 行补 ai_batch jsonb 与 ai_error
- 速览行整句重写（CLAUDE.md=AGENTS.md 同句）：渠道配置 REST-only；review-routes 有「评审人设置」卡且 admin 与项目管理员可用
- user-guide §3.4 补一句历史页手动加入评审链接领域指南

## 关键取舍与风险

- 不建文档保鲜机制（接受滞后为常态，靠审计/change 纠正）
- 新功能段落写行为语义不抄 UI 文案字面（防文案改动漂移）
- CLAUDE.md 是 agent 指令文件：只改事实性短语，不动结构语义

## 测试策略

零代码无单测；verify 阶段可执行 grep 断言三组：①过期标记清零（「17 表」「4 个 migration」「七条队列」「没有 UI 配置入口」零命中；「暂无管理端 UI」仅存渠道配置语境；**e2e-*.md 目录排除**——历史记录内旧数字不追改）②新功能关键词（「加入评审」「单文件历史」）三落点可检索 ③`git diff --stat` 触碰面仅 9 文件+change 产物，apps/packages/ops 零触碰；交叉引用一致

## Spec Patch

无（文档准确性不构成能力验收场景变更；仓库有 5 个零 delta spec 归档先例）
