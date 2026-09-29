# Design: ai-output-budget-env

## 实现说明（简短）

### 接线：完全复用 KB_AI_* 既有模式

```
env KB_AI_OUTPUT_BUDGET_TOKENS / KB_AI_REQUEST_TIMEOUT_MS
  → packages/shared config.ts ai 段（budgetFromEnv，非法值回退默认）
  → PlatformConfig.ai.outputBudgetTokens / requestTimeoutMs
  → apps/worker ai-review-worker.service.ts 装配 EngineContext
  → engine-registry.ts cached() 传入 LlmRagReviewer deps
  → llm-rag.reviewer.ts chat({ maxTokens, timeoutMs })
```

与 `contextBudget`/`diffBudget`/`impactBudget` 三兄弟同构，零新概念。

### 各文件要点

- `packages/shared/src/constants.ts`：新增 `AI_OUTPUT_DEFAULT_BUDGET_TOKENS = 2000`、
  `AI_REQUEST_DEFAULT_TIMEOUT_MS = 300_000`（默认值入词汇表，与既有 AI_* 默认同排；
  `llm-rag.reviewer.ts` 原地两个常量改为从 deps 回退，注释保留实测记录）
- `packages/shared/src/config.ts`：`ai` 段加 `outputBudgetTokens` / `requestTimeoutMs`，
  均走 `budgetFromEnv` 口径上的严格正数变体 `positiveFromEnv`（正整数或回退默认，与既有预算
  同校验口径；超时单位 ms，数值语义一致）。0 在段落预算里是「合法关闭」，但对这两个键没有
  合法语义（预算 0 = 初审必空转、超时 0 = 请求必超时），故非正数（含 0）一律回退默认——
  与 delta spec 场景「未配置时行为不变」的非正整数口径对齐
- `llm-rag.reviewer.ts` deps 增可选字段 `outputBudgetTokens?: number; requestTimeoutMs?: number`，
  `?? 默认常量` 回退——**既有单测构造形态不变**（`impactBudget` 引入时的先例）
- `ops/docker-compose.yml` worker 段：`KB_AI_OUTPUT_BUDGET_TOKENS: "${...:-2000}"`、
  `KB_AI_REQUEST_TIMEOUT_MS: "${...:-300000}"`（数值项加引号，deploy.md 既有纪律）
- `docs/kb-platform/deploy.md` 变量表两行，注明「×4 放大」语义（设 3000 → 下发 12000）
  与「仅初审这处调用」的范围

### 语义与边界

- 默认值=现状：不设 env 行为零变化（2000→下发 8000、超时 300s）
- ×4 放大倍数（`LLM_BUDGET_MULTIPLIER`）**不动**：它是适配层全局口径，牵连 notify/QA
- 实测风险随变量表记录：预算 3200 时 reasoning 曾占满预算 → content 空；调大后若撞超时，
  同步调 `KB_AI_REQUEST_TIMEOUT_MS`
- 不做 per-project 级配置（这两个值跟着部署环境/模型走，不是项目语义）

### 测试

- `packages/shared/src/config.spec.ts`：两个新键的 env 读取与非法回退
- `apps/worker/src/ai/llm-rag.reviewer.spec.ts`：注入值透传到 `llm.chat` 的
  `maxTokens`/`timeoutMs`；缺省时回退 2000/300000
- 定向 spec + 全量 `pnpm test:unit` + `pnpm --filter @kb/worker build`

## 边界与不做

- 不改重试/降级/幂等纪律；不动 notify 摘要与 QA 的预算
- 不改 `LLM_BUDGET_MULTIPLIER`、`LLM_DEFAULT_MAX_TOKENS`、适配层 `resolveMaxTokens` 逻辑
- 不加管理端 UI（env 级即可满足）
