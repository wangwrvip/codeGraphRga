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

- 阶段：`task-review` → **修复轮 1/5**（T1）
- 当前 task：**T1**（implementer=ab393ba，本轮上限 1 轮）
- 已完成：无

### T1 记录

- 任务唯一文本：`### Task 1: 环境基线确认 + shared 配置/常量/队列契约`
- 映射 OpenSpec task：无（T1 是地基，不映射 tasks.md 条目）
- 实现提交：`94df416`（shared 契约）+ `6f0a506`（compose/env 透传）；共 5 文件 / 359 insertions / 0 deletions
- RED/GREEN：RED 12 failed / 1 passed（失败原因均为功能缺失）；GREEN 新 spec 13/13、`pnpm test:unit` 107→120、`pnpm -r build` 7 包全过。审查者独立复算计数吻合，判定「有效」
- 审查结论：Spec ✅ / Quality Approved / 总体**通过**，1 个 Important + 若干 Minor
- 修复轮 1/5：Important（容器 `${VAR:-}` 导致 5 个可选字符串字段变空串，与 `?: string` 语义不符）+ Minor（spec 夹具 baseUrl 带 `/v1` 会误导 T13 拼出 `/v1/v1`）

**deferred minor（留 T22 收尾，不进展）**：
- `WatchScanJobData` 空接口触发 `@typescript-eslint/no-empty-object-type`（仓库无 lint 门禁，简报逐字要求）
- `config.ts` 的 `?? 'claude'` 内联字面量（简报未给常量名）
- `config.spec.ts` 对 `os.tmpdir()` 的隐含假设（若 CI 把 TMPDIR 指到仓库内会命中根 `.env`）

**给后续任务的提醒（审查者发现，必须带进对应任务派发）**：
- **T3**：`Number(process.env.X ?? 默认)` 遇空串得 `0` 而非 `NaN`，钳位必须 `Math.max(min, v)`，不能只做「NaN 时取默认」。
- **T13/T14/T18**：消费可选的 LLM/代理字段时**一律用真值判断**（容器路径可能给空串）；T1 已做归一化以缓解，但仍应防御。

## 风险任务记录（review_mode: standard）

| Task | 命中风险信号 | 是否派每任务 reviewer | 轮次 |
|------|-------------|---------------------|------|
| T1 | 跨模块协调 / 凭证透传（弱）/ 公共 API 契约（弱）/ diff>200 / `DONE_WITH_CONCERNS` | **是**（已派，结论通过） | 1/1（修复轮 1/5） |
