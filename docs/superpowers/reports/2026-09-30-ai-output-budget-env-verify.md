# 验证报告：ai-output-budget-env（2026-09-30）

- **change**：ai-output-budget-env（tweak，classic workflow，branch `feature/20260929/web-ui-refresh`）
- **验证模式**：full（`comet state scale` 判定：1 capability / 27 files → full；且带 delta spec，tweak 规则要求显式 full）
- **提交区间**：`40d70cd..54cefa6`（7 个 tweak 提交，基线 `03d05f7` = review-config-ui 归档提交）
- **验证依据**：openspec-verify-change 三维度（Completeness / Correctness / Coherence）+ verification-before-completion（所有结论均附本会话新鲜运行证据）

## Summary

| 维度 | 状态 |
|---|---|
| Completeness | 7/7 任务勾选；改动文件与 tasks/proposal 范围一致（14 文件，含 6 处必填字段连锁补齐） |
| Correctness | delta spec 1 Requirement / 4 Scenario 全部有实现+测试证据 |
| Coherence | design.md 接线图逐层落实；impactBudget 先例、compose 引号纪律、文档落点全部一致 |

**结论：All checks passed. Ready to archive.**（无 CRITICAL / IMPORTANT / WARNING；1 条 SUGGESTION 见下）

## 1. Completeness

### 任务完成度

`openspec/changes/ai-output-budget-env/tasks.md` 复选框解析：**7/7 `[x]`**（grep 计数 = 7，无未完成项）。

### 任务 ↔ 实现 ↔ 提交对照

| 任务 | 实现证据 | 提交 |
|---|---|---|
| 1.1 常量 | `packages/shared/src/constants.ts:73,79`（含实测风险注释：3200 reasoning 撞满 / 120s 默认超时两轮全撞） | 40d70cd |
| 1.2 config+类型 | `packages/shared/src/config.ts:53`（类型）、`:98`（`positiveFromEnv`）、`:165-166`（读取） | 73f7eaa |
| 2.1 EngineContext+装配 | `apps/worker/src/ai/engine-registry.ts:34,36`（字段）、`:119-120`（透传）；`apps/worker/src/ai/ai-review-worker.service.ts:126-127`（装配 `cfg.ai.*`） | 2511352 |
| 2.2 reviewer deps+chat | `apps/worker/src/ai/llm-rag.reviewer.ts:45,49`（可选 deps）、`:60-61`（`??` 回退）、`:66`（chat 用注入值）；模块常量已删 | fe61083 |
| 3.1 compose+deploy.md | `ops/docker-compose.yml:76-77`（数值加引号）；`docs/kb-platform/deploy.md:82-83`（×4 语义+调参风险） | 7596ecf |
| 3.2 两 spec 断言 | `packages/shared/src/config.spec.ts`（新 it：读取/未设/abc/0/-1）；`apps/worker/src/ai/llm-rag.reviewer.spec.ts`（新 it：注入透传；既有缺省断言保留） | 03ec3f8 |
| 3.3 全量+build | 见 §4 验证证据 | 54cefa6 |

### 文件数说明（tweak 文件数提示阈值 >6 的处理）

实现+测试+文档共 14 文件，超 tweak 提示阈值。超出部分全部是**新必填字段引发的构造字面量机械连锁补齐**（`engine-registry.spec` / `watch-scheduler.spec` / `watch.processor.spec` / `ai-review.int.spec` ×2 处 / `full-loop.int.spec`，各 +2 行），非范围蔓延。**已按 decision-point 协议交用户拍板，用户选择「继续 tweak（推荐）」**，理由：无质变信号（未新增 capability / public API / schema / 跨模块架构协调），升级 full 不会产生新的设计产物。

## 2. Correctness（delta spec 场景覆盖）

Requirement「初审输出预算与请求超时可配置」（`specs/ai-reviewer/spec.md`，MUST ×2）：

| Scenario | 实现证据 | 测试证据 |
|---|---|---|
| 调大输出预算（3000 → 下发 12000） | config 读取 `config.ts:165` → 装配 `ai-review-worker.service.ts:126` → 透传 `engine-registry.ts:119` → chat `llm-rag.reviewer.ts:66`；×4 放大在适配层 `resolveMaxTokens`（本次未触及） | config.spec：`3000` 读取生效；reviewer.spec：`maxTokens=3000` 透传到 `llm.chat` |
| 同步放宽超时（600000） | 同上链路 `requestTimeoutMs` | config.spec：`600000` 读取；reviewer.spec：`timeoutMs=600_000` 透传 |
| 未配置/非正整数 → 行为不变 | `positiveFromEnv`（`config.ts:98`）在 budgetFromEnv 口径上排除 0；reviewer `??` 回退默认常量 | config.spec：未设 → 2000/300000，`'0'`/`'-1'` → 回退；reviewer.spec 既有断言 `maxTokens=2000`、`timeoutMs=300_000` |
| 非法值（abc）→ 回退默认、worker 正常启动 | `positiveFromEnv` 回退不抛错，loader 正常返回 | config.spec：`'abc'` → 2000，`loadPlatformConfig` 全程不抛 |

「其余 LLM 调用方不受影响」（Scenario 1 AND 子句）：提交区间 `03d05f7...HEAD` 对 `packages/llm-client`、`apps/api`、`apps/mcp`、`apps/web` 的 diff 为**空**；notify 摘要仍用 `SUMMARY_MAX_TOKENS=128`（`apps/worker/src/notify/summary.ts:43`），QA 走 `KB_LLM_MAX_TOKENS`/自有路径，均未被触及。`LLM_BUDGET_MULTIPLIER=4` 未动。

### 与 tasks.md 的一处口径细化（已在 design.md 记录）

tasks 1.2 原文写 `budgetFromEnv`；实现为 `budgetFromEnv` 口径上的严格正数变体 `positiveFromEnv`（排除 0）。原因：delta spec 场景「未配置时行为不变」明确**非正整数**（含 0）回退默认，而段落预算的「0 = 合法关闭」语义对这两个键不成立（预算 0 = 初审必空转、超时 0 = 请求必超时）。design.md 已在 build 阶段同步补记该口径（commit 73f7eaa），spec 与实现无矛盾。

## 3. Coherence

- **接线图逐层一致**（design.md）：env → config `ai` 段 → `PlatformConfig` → service 装配 → `EngineContext` → `cached()` → reviewer deps → `chat()`，与 `contextBudget/diffBudget/impactBudget` 三兄弟完全同构，零新概念。
- **impactBudget 先例沿用**：reviewer deps 可选 + `??` 回退（`llm-rag.reviewer.ts:60-61`），既有单测构造形态不变（reviewer.spec 旧用例未改构造即全绿）。
- **compose 纪律**：数值项加引号 `"${...:-2000}"`（compose.yml:76-77，与既有 `KB_AI_*` 同款）；`docker compose config` 校验退出码 0。
- **文档落点**：deploy.md 变量表按既有格式补 worker 列两行，注明 ×4 放大（设 3000 → 下发 12000）与「仅初审这一处调用」范围、实测风险。
- **Design Doc（`docs/superpowers/specs/`）**：tweak 预设不产出 Design Doc，检查项 3/7 按预设跳过（design.md 即设计事实源）。
- **delta spec 与 design.md 无漂移**（检查项 6）：build 阶段唯一 spec 相关修改是 design.md 补记 positiveFromEnv 口径，与 delta spec 场景一致。

## 4. 验证证据（本会话新鲜运行，代码终态 03ec3f8 之后）

| 命令 | 结果 |
|---|---|
| `pnpm test:unit` | **114 文件 / 1159 用例全部通过**（Duration 11.51s；较上基线 1157 +2 = 本 change 两条新 it） |
| `pnpm --filter @kb/shared build` | **退出码 0** |
| `pnpm --filter @kb/worker build` | **退出码 0**（注：须先重建 shared——worker 的 nest build 解析 @kb/shared dist；首轮失败 4 个 TS 错误均为 dist 未重建所致，非代码缺陷，重建后 0 错误） |
| `pnpm vitest run`（定向 5 spec：config/llm-rag.reviewer/engine-registry/watch×2） | 148/148 通过 |
| `docker compose -f ops/docker-compose.yml config` | 退出码 0（仅 .env 未加载的插值 warning） |

## 5. 问题清单

- **CRITICAL**：无
- **IMPORTANT**：无
- **WARNING**：无
- **SUGGESTION**（不影响归档）：`apps/worker/test/*.int.spec.ts` 的 `EngineContext` 字面量靠 vitest 转译不做类型检查兜底，若未来加 `tsc --noEmit` 到 CI 需确认 test/ 纳入检查（本次已全部补齐字段，无现存错误）。

## 6. 结论

三维度全部通过，无阻塞项。验证结论：**PASS，可进入归档**。
