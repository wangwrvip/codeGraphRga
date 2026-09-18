# Subagent 派发进度检查点

- Change: svn-commit-notify-review
- Plan: `docs/superpowers/plans/2026-09-18-svn-commit-notify-review.md`（22 任务 T1–T22）
- review_mode: `standard`（仅风险任务派每任务 reviewer；最终一次轻量审查）
- tdd_mode: `tdd`（implementer 必须先加载 test-driven-development，回报 RED/GREEN 证据）
- build_mode: `subagent-driven-development`（主窗口只协调，禁止直接改源码）

## 预检裁决（派发 T1 前完成）

| # | 冲突 | 计划原文 | 裁决 | 判错代价 |
|---|------|---------|------|---------|
| 1 | 执行分支不一致 | 全局约束写「**工作分支**：`main`。selection = … + `main`」 | **以联合决策为准**：在 `feature/20260918/svn-commit-notify-review` 上执行。计划该行为撰写时的过期描述。 | 提交落在分支而非 main；归档时合并即可，可逆 |
| 2 | 勾选职责越权 | 计划末尾写「每个任务的最后一步都是「勾选 tasks.md 中本任务完成的条目，并与本任务的代码一起提交」」 | **以 Comet 扩展为准**：implementer **不得**勾选 plan 或 tasks.md；由协调者在按 `review_mode` 验收后勾选、提交并跑 `comet state task-checkoff`。派发 prompt 中显式禁止。 | 若 implementer 误勾选，会出现「未验收先勾选」；协调者勾选前核对工作树可纠正 |
| 3 | T1 改档范围过窄（派发方错误） | 计划白名单第 12 项允许改 `ops/docker-compose.yml`（api/worker 追加 `KB_*` 透传）与 `.env`；我在 T1 派发 prompt 里写「只有简报 Files 一节的 4 个 shared 文件」，把 compose/env 排除了 | **以计划白名单为准**：T1 补齐 `ops/docker-compose.yml`（锚点块追加，一次覆盖 api+worker）与 `.env`（新 `KB_*` 键）。implementer 当时按我的窄约束执行、未越权，行为正确。 | 若不该补：多一次纯追加提交，可 revert；若该补而未补：`--profile full` 容器读不到新变量、静默回落默认值 |
| 4 | T2 迁移漏索引（计划层遗漏，协调者裁定补） | 计划未要求 `subscriptions(project_id)` 索引；T10 扇出查询 `WHERE project_id=$1` 用不上唯一约束 `(user_id, project_id, path_pattern)`（前导列是 `user_id`） | **在 0002 合入前补上** `ix_subscriptions_project`。理由：该表在每批提交的通知扇出热路径上，而迁移一旦被别处应用就不能再改，事后只能另开迁移——现在补是唯一干净窗口。 | 若不该补：小表上多一个索引，可忽略；若该补而未补：扇出热路径顺序扫描，事后修复需新增迁移 |

### 跨任务档案/接口共享（已核，无冲突）

| 产出方 | 消费方 | 共享面 | 结论 |
|--------|--------|--------|------|
| T1 | 全部 | `shared/{constants,config,dto}` | 必须最先，计划已排序 ✓ |
| T2 | T3–T19 | 迁移 + 7 新实体 + `project.entity` 扩列 | 计划已排序 ✓ |
| T6 | T7、T20 | `shared/diff.ts`（diff 解析器搬迁）、`shared/impact.ts` | T6 先于 T7 ✓ |
| T9 | T10、T13 | `shared/{glob,quiet-hours,render-batch}` | T9 先于两者 ✓ |
| T12 | T14 | `apps/api/src/reviews/{service,controller}.ts` | T12 先于 T14 ✓ |
| T13 | T19 | `apps/worker/src/review/review.processor.ts`（追加 aiQueue 投递） | T13 先于 T19 ✓ |
| T15 | T16 | `apps/web/src/{api.ts,routes.ts,App.vue}` | T15 先于 T16，追加式改动 ✓ |
| T8/T10/T13/T19 | — | `apps/worker/src/sync/audit.ts`（白名单 8：仅扩 kind 联合类型） | 多处追加同一行；按序执行不冲突 ✓ |

### 计划要求但 reviewer 可能判为缺陷者（已核）

- T6 把 `apps/api/src/history/diff-parser.ts` 改为对 `@kb/shared` 的纯 re-export：计划已给出理由（worker 与 api 必须共用同一解析器）与「零行为变化」证据（既有 8 个用例全绿）。**裁定为正当**，非缺陷。
- T20「Modify: 无，只加测试」：符合集成测试定位，非缺陷。

## 当前状态

- 阶段：`task-review` → **修复轮 1/5**（T2）
- 当前 task：**T2**（implementer=a394ef7，本轮上限 1 轮）
- 已完成：**T1**（`94df416`+`6f0a506`+`86b2e89`，勾选于 `05f1ed6`）

### T2 记录

- 任务唯一文本：`### Task 2: 迁移 1760000000002 + 全部新实体`
- 映射 OpenSpec task：**4.1**（新建 reviews/review_comments/subscriptions 等数据模型）
- 实现提交：`0587b8b`（12 文件 +497/-3）
- RED/GREEN：RED 7/7 失败（`relation "reviews" does not exist`）；GREEN 新迁移测试 7/7 + 全量集成 11 文件/66 用例 + 单测 123/123 + build 7 包。`up`/`down` **双向实跑**（kb_test 走 runMigrations/undoLastMigration；dev 库 14表↔7表、projects 32列↔19列），审查者独立 psql 复核终态一致 → 证据「有效」
- 审查结论：Spec ✅ / Quality Approved / 总体**通过**；无 Critical、无 Important。审查者独立裁定「13 列而非 12 列」正确（简报内部笔误）
- 修复轮 1/5：协调者裁定补 `subscriptions(project_id)` 前导索引（见裁决 4）
  - 修复提交 `ba72536`（3 文件 +17/-1）：`up()` 加 `ix_subscriptions_project`、`down()` 对称 `DROP INDEX IF EXISTS`（位于删表循环之前）、`SubscriptionEntity` 补 `@Index`、测试查 `pg_indexes` 断言先红后绿
  - 修复轮 RED/GREEN：RED「subscriptions 有 project_id 前导索引」失败（`expected [] to have a length of 1 but got +0`），其余 7 个仍绿 → GREEN 新用例 **8/8**；集成 **67**、单测 123、build 7 包；dev 库 up/down 重跑 **14表/32列 → 7表/19列 → 14表/32列**，索引 down 后消失、up 后出现
  - 定向复查：**全部已落实**，修复 diff 内无新破坏；复查者独立推演计数口径与 `InitFoundation` 19 列 + 0002 13 列吻合
  - 低危观察（非破坏）：新用例对「已应用过 0002 的 kb_test」首轮会红，需 undo/up 刷新——是「修补已被应用的迁移」这一裁定的固有代价，非代码缺陷

**deferred minor（留 T22 收尾）**：
- `down()` 步骤顺序与简报字面描述相反（结果等价，改无收益）
- `project.entity.ts` 两行重复 import（为保 diff 纯追加）
- 两个数组列缺实体级默认值；两个 DESC 索引无法在实体元数据表达；`reviews.decided_by`/`review_comments.author_id` 无 FK（T14/T16 展示作者需空回退）
- `migrate-commit-notify.int.spec.ts` 的「精确集合」断言是**未来迁移的绊线**（后续 change 加列会误报，届时更新期望集合即可，非回归）

**给后续任务的提醒（必须带进对应任务派发）**：
- **T3**：`Number(process.env.X ?? 默认)` 遇空串得 `0` 而非 `NaN`，钳位必须 `Math.max(min, v)`，不能只做「NaN 时取默认」。
- **T3+（凡读写项目新配置）**：新列**不会**自动出现在 API 响应里——`toProjectView` 是显式白名单；必须同时改 `projects.service.ts` 的 `toViewRow`（`SELECT p.*` 映射）、`toProjectView` 与 DTO，否则接口拿不到/回显不出新配置（并注意别把 `hook_token_enc` 等泄漏出去）。
- **T13/T14/T18**：消费可选的 LLM/代理字段时**一律用真值判断**（容器路径可能给空串）；T1 已做归一化以缓解，但仍应防御。

## 风险任务记录（review_mode: standard）

| Task | 命中风险信号 | 是否派每任务 reviewer | 轮次 |
|------|-------------|---------------------|------|
| T1 | 跨模块协调 / 凭证透传（弱）/ 公共 API 契约（弱）/ diff>200 / `DONE_WITH_CONCERNS` | **是**（结论通过） | 1/1（修复轮 1/5 → 复查「全部已落实」） |
| T2 | **数据/schema 迁移** / 公共 API 契约（包内）/ diff>200 | **是**（结论通过） | 1/1（修复轮 1/5） |
