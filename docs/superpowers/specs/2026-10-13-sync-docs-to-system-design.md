---
comet_change: sync-docs-to-system
role: technical-design
canonical_spec: openspec
archived-with: 2026-10-13-sync-docs-to-system
status: final
---

# sync-docs-to-system 技术设计（Design Doc）

对 open 阶段 design.md 五决策的可执行细化。事实基准采集于 2026-10-13：DB 22 张业务表、`packages/db/src/migrations/` 12 个迁移（0000–0010＋0012，无 0011）、`packages/shared/src/constants.ts` 8 个队列常量、compose 41 个 `KB_*`、`ProjectDetailView` 五张管理卡、`HistoryView`/`CommitDiffView`/`api.ts` 实际行为。

## 1. 修订措辞方案

### 1.1 REST 口径改写规则（只删排他、保留等效）

卡片与 REST 是同一后端的两个入口面。所有改写遵循：

- **删**：排他性声明——「仅 API」「只能用 REST」「没有 UI 配置入口」「暂无管理端 UI」（在已有 UI 的语境）
- **留**：REST 端点形态与语义（`PATCH /admin/projects/:id`、`PUT …/review-routes` 整体替换等），注明「卡片与 REST 等效，同一后端」
- **收敛**：user-guide:115 的 REST-only 清单收敛为四项仍真者——渠道凭据、静默时段、watch 间隔、hook token

### 1.2 数字与枚举对齐

| 项 | 旧 | 新 |
|---|---|---|
| 业务表数 | 17 | 22 |
| 迁移文件 | 4（0000–0003） | 12（0000–0010＋0012，无 0011） |
| BullMQ 队列 | 7 | 8（补 `commit-diff`） |
| worker 处理器组 | 6 | 7（补 commitdiff） |
| `reviews.ai_state` | pending/done/unavailable | ＋`partial`（成功批保留＋批次摘要） |
| AI 状态列文案 | 待初判/初判中/已初判/不可用/失败 | ＋「部分完成」 |

### 1.3 新表行落位（architecture §4）

按既有域分组落位，行文从实体头注释提炼一句话要点：

- **产品与项目**域：`project_user_access`（白名单整体替换、移除级联删订阅、名单内用户=项目管理员）
- **同步与审计**域：`commit_diffs`（历史 diff/对比按需落库；api 只读、worker 经 `commit-diff` 队列拉取；未命中 202 前端轮询；error 行带冷却窗）
- **评审**域：`review_files`（评审×文件一行，hunks jsonb、项目相对路径、截尾/skipped 标注）、`review_verdicts`（(review,user) 唯一、approved/rejected 个人结论）、`reviewer_subscription_links`（评审人自动订阅「系统代建」映射，owns_subscription 决定移出名单时是否删订阅）
- `reviews` 行补 `ai_batch` jsonb（批次摘要）与 `ai_error`

## 2. 三层落点分工（新增覆盖）

每功能只在一层写全量，其余层一句＋互链，禁止三处复制：

| 功能 | software-manual §6.4（操作） | user-guide-search-browse（用户视角） | review-workflow-guide（语义） |
|---|---|---|---|
| 加入评审/查看评审 | 步骤：行内按钮两态（未加入→「加入评审」；已加入→「查看评审」链接） | §三 一句＋链接 | 新小节：与自动评审同款 worker 流程（含 AI 初审）；200 直返评审 id / 202 异步建两态；单文件历史模式不提供；autoReview 关闭也不影响手动加入 |
| diff 详情页 | 步骤：点「查看 diff」跳详情页（左文件树＋右新旧对比），返回带回过滤态 | §三 用详情页行为替换旧行内展开描述（LRU 缓存句删除或改写为按需落库语义） | 不写（评审 diff 有既有章节） |
| 单文件历史 | §6.4 一句入口 | §二 文件页 History 按钮；§三 `?path=` 标签可清除回全项目 | 不写 |

user-guide.md §3.4 补一句「也可在历史页对单笔提交手动加入评审」链到 review-workflow-guide。

## 3. 速览行精确文案（CLAUDE.md 与 AGENTS.md 同句替换）

原：「渠道配置走 `PUT /admin/projects/:id/channels/:kind`（含 `POST …/:kind/test`），评审人路由走 `PUT /admin/projects/:id/review-routes`（**整体替换**）——后两者 `@Roles('admin')` 且**暂无管理端 UI**。」

新：「渠道配置走 `PUT /admin/projects/:id/channels/:kind`（含 `POST …/:kind/test`，**REST-only 无管理端 UI**）；评审人路由走 `PUT /admin/projects/:id/review-routes`（**整体替换**，项目详情「评审人设置」卡片可维护，GET/PUT 对 admin 与项目管理员开放）。」

## 4. 验证断言设计（verify 阶段执行）

零代码故无单测/vue-tsc 面；验证=可执行 grep 断言＋diff 面检查：

1. **过期标记清零**（排除 `e2e-*.md`——历史测试记录内旧数字不追改）：`grep -r "17 表\|4 个 migration\|七条队列\|没有 UI 配置入口"` 零命中；「暂无管理端 UI」仅存渠道配置语境；`ai_state` 相关枚举均含 partial
2. **新覆盖可检索**：「加入评审」「单文件历史」在三个落点文档各自命中；「diff 详情」在 manual 与 search-browse 命中
3. **零代码**：`git diff --stat <base>...HEAD` 触碰面=9 文件＋change 产物＋Design Doc/plan/验证报告；`-- apps packages ops` 零触碰
4. **交叉引用一致**：user-guide↔ai-engine-setup↔notify-channels-setup 的 UI 口径互证；相对链接文件名有效

## 5. 边界条件与风险

- **e2e 例外**：断言 1 必须排除 e2e 目录，否则必然假失败（历史材料按当时事实写）
- **语境判定**：「暂无管理端 UI」渠道语境为真——断言按命中行上下文判，不做全局零命中
- **半句残留**：速览行整句替换，防「后两者」指代悬空
- **再次过期**：不建保鲜机制；接受滞后，后续审计纠正（proposal 已记基准日期）
- **CLAUDE.md 语义**：只改事实短语，不动指令结构与 products/ 只读等约束句

## 6. 回滚

纯文档：`git revert` 归档提交即全量回滚，无数据/部署语义。归档后 1012 deploy bundle 需重打（内含 docs/kb-platform）。
