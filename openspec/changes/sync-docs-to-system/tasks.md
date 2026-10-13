# sync-docs-to-system 任务清单

## 1. architecture.md 事实基准对齐

- [x] 1.1 §2.1 与 §6 队列口径：七条→八条、六组→七组处理器，补 `commit-diff` 队列行（api 入队/worker 拉取、按需落库 commit_diffs）；§3.2 链路图补历史 diff 按需落库节点与 ai-review 分批（单批阈值 `KB_AI_DIFF_BUDGET`、`partial`）一句
- [x] 1.2 §2.2 `packages/db` 行：17 表/4 个 migration → 22 表/12 个 migration
- [x] 1.3 §4 数据模型：标题 17→22；补 5 张缺失表行（`project_user_access`/`commit_diffs`/`review_files`/`review_verdicts`/`reviewer_subscription_links`，描述从实体头注释提炼）；`reviews` 行 ai_state 枚举补 `partial`、补 `ai_batch` jsonb；迁移列表 4 个文件更新为 12 个（0000–0010＋0012，无 0011）

## 2. 用户文档 REST-only 过期口径修正

- [x] 2.1 `user-guide.md`：§3.4 autoReview 与 §3.5 AI 开关/引擎的「admin REST」口径改为项目详情卡片入口；§3.5 ai_state 枚举补 `partial`；:115「这些配置目前都没有管理端 UI」收敛为真实仍 REST-only 清单（渠道凭据/静默时段/watch 间隔/hook token）
- [x] 2.2 `software-manual.md`：§6.7 前置「autoReview 仅 API」与 §6.8 前置「仅 API」改为项目详情卡片入口；§6.8 AI 状态列补「部分完成」
- [x] 2.3 `ai-engine-setup.md` §一：「项目没有 UI 配置入口（同渠道配置与路由规则）」改为 AI 初审卡有 UI、评审路由有「评审人设置」卡、渠道配置仍 REST-only
- [x] 2.4 `notify-channels-setup.md` §二：web 页面列举更新，补「订阅页投递地址当前仅提供邮箱输入（企微/钉钉暂屏蔽）」口径
- [x] 2.5 `review-workflow-guide.md` §2.1：开关入口补项目详情「自动评审」卡片（开关＋评审/升级时限）

## 3. 缺失功能覆盖（已交付零文档）

- [x] 3.1 `software-manual.md` §6.4：操作步骤改为「查看 diff」跳 diff 详情页（左文件树＋右对比）；补「加入评审/查看评审」按钮说明（整工程历史开放，未加入可加入、已加入跳评审）与单文件历史模式
- [x] 3.2 `user-guide-search-browse.md`：§二补文件页 History 按钮（单文件历史入口）；§三补 diff 详情页行为、加入评审、单文件历史模式（`?path=` 标签可清除回全项目）
- [x] 3.3 `review-workflow-guide.md`：补「手动加入评审」语义小节（与自动评审同款 worker 流程含 AI 初审；200 直返评审 id/202 异步建两态；单文件历史模式不提供）

## 4. 仓库速览行修正

- [x] 4.1 `CLAUDE.md` 速览行：「后两者 `@Roles('admin')` 且暂无管理端 UI」→ review-routes 已有「评审人设置」卡片且 GET/PUT 已放行项目管理员；渠道配置仍 REST-only（`@Roles('admin')` 不变）
- [x] 4.2 `AGENTS.md` 同一行同步

## 5. 验证与收尾

- [ ] 5.1 全量断言：过期标记清零（grep「17 表」「4 个 migration」「七条队列」零命中；「暂无管理端 UI」仅存渠道配置语境；「没有 UI 配置入口」零命中）；新功能关键词（「加入评审」「diff 详情」/「单文件历史」）在三个落点文档可检索；22/12/8 数字与事实基准一致
- [ ] 5.2 零代码断言：`git diff --stat` 触碰面仅 docs/kb-platform 7 篇＋CLAUDE.md＋AGENTS.md＋change 产物；交叉引用相对链接完好
