# Comet Design Handoff

- Change: sync-docs-to-system
- Phase: design
- Mode: compact
- Context hash: 4c1f6274483195ce2d22283bbfaca1d3c82dee8c1f960d64ff68c1a2d1fbffb4

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/sync-docs-to-system/proposal.md

- Source: openspec/changes/sync-docs-to-system/proposal.md
- Lines: 1-40
- SHA256: aa9246bcf611ae91c5952c31f6309fbe15b7effa325a5c2cafb60309d9af351e

```md
# sync-docs-to-system 提案

## Why

平台经 B/C 迭代与多轮 tweak 后，`docs/kb-platform` 与 CLAUDE.md/AGENTS.md 速览中沉淀了一批**与系统现状矛盾的过期声明**（表数 17 vs 实际 22、迁移 4 vs 实际 11、队列 7 vs 实际 8、`ai_state` 缺 `partial`、「自动评审/AI 初审/评审路由没有管理端 UI」等），且三个已交付功能（历史页「加入评审」、diff 详情页、单文件历史模式）**零文档覆盖**。文档读者（部署者/管理员/用户/后续 agent）此刻拿到的是会误导决策的错误事实。

## What Changes

纯文档修订，**零代码、零测试、零 compose、零迁移**。三类修订：

1. **过期声明修正**（与现状矛盾处就地改写）：
   - `architecture.md`：§2.1 七条队列/六组处理器→八条/七组（补 commit-diff）；§2.2 packages/db 17 表/4 迁移→22 表/11 迁移；§4 标题 17→22、补 5 张缺失表（project_user_access / commit_diffs / review_files / review_verdicts / reviewer_subscription_links）、reviews 行 ai_state 补 `partial` 与 `ai_batch` jsonb、迁移列表 0003→0012；§6 七条→八条并补 commit-diff 行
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
- 事实基准（2026-10-13 采集）：DB 22 张业务表、`packages/db/src/migrations/` 11 个迁移文件（0000–0010＋0012，无 0011）、8 条 BullMQ 队列常量、compose 41 个 `KB_*`、web 项目详情页五张管理卡
- 后续动作（不在本 change 文件面）：归档后 1012 deploy bundle 因 docs 变更需重打

```

## openspec/changes/sync-docs-to-system/design.md

- Source: openspec/changes/sync-docs-to-system/design.md
- Lines: 1-41
- SHA256: 39c9f8cda444f2a33ad7670a58f066c0e230a6443a2aef900652528e76361c6b

```md
# sync-docs-to-system 设计（高层框架）

## Context

2026-10-13 完成只读审计：以四类事实基准（DB 22 张业务表、`packages/db/src/migrations/` 11 个文件、`packages/shared/src/constants.ts` 8 个队列常量、`ops/docker-compose.yml` 41 个 `KB_*`，外加 web `ProjectDetailView` 五张管理卡与 `HistoryView`/`CommitDiffView` 实际行为）对照 `docs/kb-platform/` 20 篇文档，定位出 6 篇含过期声明、3 个已交付功能零覆盖、CLAUDE.md/AGENTS.md 各 1 行双过期。本 change 把这 9 个文件同步到当前系统状态。

## Goals / Non-Goals

**Goals**
- 过期声明就地修正：数字（22 表/11 迁移/8 队列）、枚举（ai_state 含 partial）、UI 入口口径（管理卡）、REST-only 清单收敛
- 缺失功能补覆盖：历史页「加入评审/查看评审」、「查看 diff」跳 diff 详情页、单文件历史模式
- CLAUDE.md/AGENTS.md 速览行同步（review-routes 已有 UI 且放行项目管理员；渠道配置仍 REST-only）

**Non-Goals**
- 零代码/零测试/零 compose/零迁移
- 不重写 e2e-*.md 历史测试记录（历史材料，不追现状）
- 不动审计确认新鲜的文档（deploy/qa-guide/mcp-access-setup/pat-management/project-access-guide/logging/server-deploy-runbook）
- 不做文档结构重组、风格统一或扩写（只改错、只补缺，不顺带润色）
- bundle 重打是归档后的交付动作，不在本 change 文件面

## Decisions

1. **就地改写而非标注式更新**（不写「2026-10 更新：」时间戳段落）。理由：文档定位是「当前系统的事实描述」，读者按最新版本阅读；历史由 git 承担。备选「追加勘误节」被否——两套口径并存会继续误导。
2. **事实基准唯一化**：所有数字/清单以代码与运行时为事实源（entities 目录、migrations 目录、constants.ts、compose、DB 实况），不互相抄文档。新增表行描述从实体文件头部注释提炼（如 commit_diffs 的「按需落库＋202 轮询」）。
3. **新功能覆盖落点跟随读者路径**：加入评审/diff 详情页/单文件历史按「操作步骤文档（software-manual §6.4）→ 用户指南（user-guide-search-browse §二/§三）→ 领域指南（review-workflow-guide §二）」三层各写一处，深度不同（manual 写操作、guide 写语义与边界），不三处复制同一段。
4. **零 delta spec**：文档准确性不构成能力验收场景变更，Capabilities 为空；不伪造 MODIFIED requirement 污染主 spec。
5. **CLAUDE.md 与 AGENTS.md 同步修**：两文件速览段重复承载同一事实，只改 CLAUDE.md 会留下第二套过期口径。

## Risks / Trade-offs

- [再次过期] → 本 change 收尾不建「文档保鲜」机制；接受文档滞后是常态，靠后续 change/审计纠正。已在 proposal 记录事实基准采集日期。
- [新功能段落与实现细节漂移（如 200/202 两态）] → 覆盖段落以 `api.ts` 注释与视图源码为准写行为语义，不抄 UI 文案字面。
- [CLAUDE.md 是 agent 指令文件，改错会误导后续 agent] → 只改两处事实性短语（角色与 UI 存在性），不动结构与指令语义。

## Migration Plan

纯文档，无部署/回滚语义；git revert 即全量回滚。归档后需重打 1012 deploy bundle（其内含 docs/kb-platform）。

## Open Questions

无——审计已完成，全部修订点均有代码/运行时证据。

```

## openspec/changes/sync-docs-to-system/tasks.md

- Source: openspec/changes/sync-docs-to-system/tasks.md
- Lines: 1-31
- SHA256: 596a40472451875762e8d6d192ef179dce606bf40aa7c9e55936b7498079917e

```md
# sync-docs-to-system 任务清单

## 1. architecture.md 事实基准对齐

- [ ] 1.1 §2.1 与 §6 队列口径：七条→八条、六组→七组处理器，补 `commit-diff` 队列行（api 入队/worker 拉取、按需落库 commit_diffs）；§3.2 链路图补历史 diff 按需落库节点与 ai-review 分批（单批阈值 `KB_AI_DIFF_BUDGET`、`partial`）一句
- [ ] 1.2 §2.2 `packages/db` 行：17 表/4 个 migration → 22 表/11 个 migration
- [ ] 1.3 §4 数据模型：标题 17→22；补 5 张缺失表行（`project_user_access`/`commit_diffs`/`review_files`/`review_verdicts`/`reviewer_subscription_links`，描述从实体头注释提炼）；`reviews` 行 ai_state 枚举补 `partial`、补 `ai_batch` jsonb；迁移列表 4 个文件更新为 11 个（0000–0010＋0012，无 0011）

## 2. 用户文档 REST-only 过期口径修正

- [ ] 2.1 `user-guide.md`：§3.4 autoReview 与 §3.5 AI 开关/引擎的「admin REST」口径改为项目详情卡片入口；§3.5 ai_state 枚举补 `partial`；:115「这些配置目前都没有管理端 UI」收敛为真实仍 REST-only 清单（渠道凭据/静默时段/watch 间隔/hook token）
- [ ] 2.2 `software-manual.md`：§6.7 前置「autoReview 仅 API」与 §6.8 前置「仅 API」改为项目详情卡片入口；§6.8 AI 状态列补「部分完成」
- [ ] 2.3 `ai-engine-setup.md` §一：「项目没有 UI 配置入口（同渠道配置与路由规则）」改为 AI 初审卡有 UI、评审路由有「评审人设置」卡、渠道配置仍 REST-only
- [ ] 2.4 `notify-channels-setup.md` §二：web 页面列举更新，补「订阅页投递地址当前仅提供邮箱输入（企微/钉钉暂屏蔽）」口径
- [ ] 2.5 `review-workflow-guide.md` §2.1：开关入口补项目详情「自动评审」卡片（开关＋评审/升级时限）

## 3. 缺失功能覆盖（已交付零文档）

- [ ] 3.1 `software-manual.md` §6.4：操作步骤改为「查看 diff」跳 diff 详情页（左文件树＋右对比）；补「加入评审/查看评审」按钮说明（整工程历史开放，未加入可加入、已加入跳评审）与单文件历史模式
- [ ] 3.2 `user-guide-search-browse.md`：§二补文件页 History 按钮（单文件历史入口）；§三补 diff 详情页行为、加入评审、单文件历史模式（`?path=` 标签可清除回全项目）
- [ ] 3.3 `review-workflow-guide.md`：补「手动加入评审」语义小节（与自动评审同款 worker 流程含 AI 初审；200 直返评审 id/202 异步建两态；单文件历史模式不提供）

## 4. 仓库速览行修正

- [ ] 4.1 `CLAUDE.md` 速览行：「后两者 `@Roles('admin')` 且暂无管理端 UI」→ review-routes 已有「评审人设置」卡片且 GET/PUT 已放行项目管理员；渠道配置仍 REST-only（`@Roles('admin')` 不变）
- [ ] 4.2 `AGENTS.md` 同一行同步

## 5. 验证与收尾

- [ ] 5.1 全量断言：过期标记清零（grep「17 表」「4 个 migration」「七条队列」零命中；「暂无管理端 UI」仅存渠道配置语境；「没有 UI 配置入口」零命中）；新功能关键词（「加入评审」「diff 详情」/「单文件历史」）在三个落点文档可检索；22/11/8 数字与事实基准一致
- [ ] 5.2 零代码断言：`git diff --stat` 触碰面仅 docs/kb-platform 7 篇＋CLAUDE.md＋AGENTS.md＋change 产物；交叉引用相对链接完好

```
