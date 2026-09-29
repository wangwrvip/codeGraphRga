# Proposal: ai-output-budget-env

## Why

用户实测：`llm-rag` 初审在模型输出超过 max_tokens=8000 时被截断（findings 不完整/解析失败）。
这个 8000 是代码常量算出来的——`OUTPUT_BUDGET_TOKENS(2000) × LLM_BUDGET_MULTIPLIER(4)`
（`apps/worker/src/ai/llm-rag.reviewer.ts:14`），不是可配参数；服务器上要调只能改代码 + 重建镜像。
同一处的 `REQUEST_TIMEOUT_MS(300s)` 也是常量：预算调大后生成时长随之变长，超时需要能跟着调
（代码里留有实测记录：预算 3200 时 reasoning 占满预算、预算 8000 时曾两轮全撞 120s 默认超时）。

## What Changes

- 新增两个 worker env（默认值=现状，行为零变化）：
  - `KB_AI_OUTPUT_BUDGET_TOKENS`（默认 2000；适配层仍 ×4 放大，即默认下发 max_tokens=8000）
  - `KB_AI_REQUEST_TIMEOUT_MS`（默认 300000，仅初审这一处 LLM 调用）
- 接线沿用 `KB_AI_*` 既有模式：`config.ts` `ai` 段 `budgetFromEnv` 读取 → `cfg.ai.*` →
  worker `EngineContext` 透传 → `LlmRagReviewer` deps 可选字段（缺省回退默认，沿用 `impactBudget` 先例）
- `ops/docker-compose.yml` worker 白名单补两行（数值加引号）；`docs/kb-platform/deploy.md` 变量表补两行
- 补测试：config 读取回退 + reviewer 使用注入值/默认值

## Capabilities

- **Modified Capabilities**: `ai-reviewer`（ADDED requirement：初审输出预算与请求超时支持环境变量配置）
- **New Capabilities**: 无

## Impact

- 代码：`packages/shared/src/{constants,config}.ts`、`apps/worker/src/ai/{engine-registry,ai-review-worker.service,llm-rag.reviewer}.ts`
- 配置/文档：`ops/docker-compose.yml`、`docs/kb-platform/deploy.md`
- 不改引擎语义、不改重试/降级纪律、不动其他 LLM 调用方（notify 摘要 / QA）
- 交付：并入 B 迭代 worker 镜像重打包
