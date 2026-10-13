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
