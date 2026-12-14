# TASK-012 proposal：ai-review-unavailable-fix

> 本页是历史归档的登记页；完整原文见 `../res/TASK-012/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-012 |
| 日期 | 2026-09-28 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `openspec/changes/archive/2026-09-28-ai-review-unavailable-fix` |
| 证据 | `任务列表/res/TASK-012/` |

## 概要

评审页 AI 意见区对 `ai_state='unavailable'` 写死展示「AI 初审不可用（未配置引擎）」（`ReviewDetailView.vue` 的 `aiEmptyText`），但真库取证（dev kb，2026-09-28）：评审 23/24/25 及另 1 笔共 4 笔 unavailable 的 `ai_error` 全部是「AI 初审失败（已重试 1 次）：LLM 未产出 content（reasoning 可能占满预算）」——引擎**已配置**，真正原因是 glm-5.3-flash 的 reasoning 撞满 `max_tokens` 上限致 content 为空的概率性长尾失败。误导文案把排查方向带偏（用户以为是配置问题），且真实失败原因已落库却不展示。

## 范围

- **文案**：`aiEmptyText` 的 `unavailable` 分支改为展示 `aiError` 真实原因（与既有 `failed` 分支同构：`AI 初审不可用：${aiError ?? '原因未知'}`）。「未配置 LLM 端点」确实也是一种 unavailable 原因（reviewer 在 `llm===null` 时抛出），展示 `aiError` 恰好把它如实带出来，无需特判分支。
- **预算**：`OUTPUT_BUDGET_TOKENS` 800 → 2000（下发 `max_tokens` 3200 → 8000），给 reasoning 留足长尾余量；注释同步。
- **超时联动**（verify 后新失败证据追加）：预算加宽后生成时长随之变长，首轮部署后重跑初审两轮全撞 `LLM_REQUEST_TIMEOUT_MS=120_000` 默认超时（页面展示「AI 初审失败（已重试 1 次）：LLM 请求超时（120000ms…）」）。reviewer 调用显式传 `timeoutMs: 300_000`——只放宽初审这一处，notify 摘要 / QA 等其他 LLM 调用方预算小、维持默认不受影响。
- **测试**：worker 侧 `llm-rag.reviewer.spec.ts` 钉 `maxTokens` 的断言 800 → 2000；web 侧按本仓惯例（.vue 无渲染单测、接线用源码断言）在 `review-detail-wiring.spec.ts` 追加 unavailable 分支展示 `aiError`、且不再有写死「未配置引擎」文案的断言。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
