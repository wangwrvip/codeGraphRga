# Tasks: ai-output-budget-env

## 1. shared 层配置面

- [x] 1.1 `packages/shared/src/constants.ts` 新增 `AI_OUTPUT_DEFAULT_BUDGET_TOKENS = 2000`、`AI_REQUEST_DEFAULT_TIMEOUT_MS = 300_000`（含实测风险注释）
- [x] 1.2 `packages/shared/src/config.ts` `ai` 段新增 `outputBudgetTokens` / `requestTimeoutMs`（`budgetFromEnv` 读 `KB_AI_OUTPUT_BUDGET_TOKENS` / `KB_AI_REQUEST_TIMEOUT_MS`）并补 `PlatformConfig` 类型

## 2. worker 接线

- [x] 2.1 `apps/worker/src/ai/engine-registry.ts` `EngineContext` 增两字段并透传 `LlmRagReviewer` deps；`ai-review-worker.service.ts` 装配 `cfg.ai.*`
- [x] 2.2 `apps/worker/src/ai/llm-rag.reviewer.ts` deps 增可选 `outputBudgetTokens`/`requestTimeoutMs`（`??` 回退新常量，既有单测构造形态不变），`chat()` 调用处改用注入值

## 3. 部署面与测试

- [ ] 3.1 `ops/docker-compose.yml` worker 白名单补两行（数值加引号，默认 2000/300000）；`docs/kb-platform/deploy.md` 变量表补两行（含 ×4 语义与调参风险）
- [ ] 3.2 `config.spec.ts` 补两键读取/回退断言；`llm-rag.reviewer.spec.ts` 补注入透传与默认回退断言；定向 spec 通过
- [ ] 3.3 全量 `pnpm test:unit` 通过 + `pnpm --filter @kb/worker build` 成功
