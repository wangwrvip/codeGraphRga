# TASK-015 ai-output-budget-env

> 本页是历史归档的登记页；完整原文见 `../res/TASK-015/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-015 |
| 日期 | 2026-09-29 |
| 状态 | 已完成（已归档） |
| 模块 | worker/api |
| 来源 | `openspec/changes/archive/2026-09-29-ai-output-budget-env` |
| 证据 | `任务列表/res/TASK-015/` |

## 概要

用户实测：`llm-rag` 初审在模型输出超过 max_tokens=8000 时被截断（findings 不完整/解析失败）。 这个 8000 是代码常量算出来的——`OUTPUT_BUDGET_TOKENS(2000) × LLM_BUDGET_MULTIPLIER(4)` （`apps/worker/src/ai/llm-rag.reviewer.ts:14`），不是可配参数；服务器上要调只能改代码 + 重建镜像。 同一处的 `REQUEST_TIMEOUT_MS(300s)` 也是常量：预算调大后生成时长随之变长，超时需要能跟着调 （代码里留有实测记录：预算 3200 时 reasoning 占满预算、预算 8000 时曾两轮全撞 120s 默认超时）。

## 范围

- 新增两个 worker env（默认值=现状，行为零变化）：
- `KB_AI_OUTPUT_BUDGET_TOKENS`（默认 2000；适配层仍 ×4 放大，即默认下发 max_tokens=8000）
- `KB_AI_REQUEST_TIMEOUT_MS`（默认 300000，仅初审这一处 LLM 调用）
- 接线沿用 `KB_AI_*` 既有模式：`config.ts` `ai` 段 `budgetFromEnv` 读取 → `cfg.ai.*` →
- `ops/docker-compose.yml` worker 白名单补两行（数值加引号）；`docs/kb-platform/deploy.md` 变量表补两行
- 补测试：config 读取回退 + reviewer 使用注入值/默认值

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
