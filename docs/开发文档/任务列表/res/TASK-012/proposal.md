# proposal：ai-review-unavailable-fix

## Why

评审页 AI 意见区对 `ai_state='unavailable'` 写死展示「AI 初审不可用（未配置引擎）」（`ReviewDetailView.vue` 的 `aiEmptyText`），但真库取证（dev kb，2026-09-28）：评审 23/24/25 及另 1 笔共 4 笔 unavailable 的 `ai_error` 全部是「AI 初审失败（已重试 1 次）：LLM 未产出 content（reasoning 可能占满预算）」——引擎**已配置**，真正原因是 glm-5.3-flash 的 reasoning 撞满 `max_tokens` 上限致 content 为空的概率性长尾失败。误导文案把排查方向带偏（用户以为是配置问题），且真实失败原因已落库却不展示。

预算侧根因：`llm-rag.reviewer.ts` 的 `OUTPUT_BUDGET_TOKENS=800` 经 `LlmClient` 适配层 ~4× 放大成 `max_tokens=3200` 下发；端点探测（带 `x-opencode-session` 头、初审形态请求）实测 reasoning 3026 字符 + completion 1903/3200——余量薄，大 diff/复杂提交的 reasoning 长尾会撞满 3200 → content 空 → `client.ts:184` 抛「LLM 未产出 content」→ reviewer 重试一轮仍败（同一 sessionId，上游继续在同预算上撞）→ T19 落 `ai_state='unavailable'`。

## What Changes

- **文案**：`aiEmptyText` 的 `unavailable` 分支改为展示 `aiError` 真实原因（与既有 `failed` 分支同构：`AI 初审不可用：${aiError ?? '原因未知'}`）。「未配置 LLM 端点」确实也是一种 unavailable 原因（reviewer 在 `llm===null` 时抛出），展示 `aiError` 恰好把它如实带出来，无需特判分支。
- **预算**：`OUTPUT_BUDGET_TOKENS` 800 → 2000（下发 `max_tokens` 3200 → 8000），给 reasoning 留足长尾余量；注释同步。
- **超时联动**（verify 后新失败证据追加）：预算加宽后生成时长随之变长，首轮部署后重跑初审两轮全撞 `LLM_REQUEST_TIMEOUT_MS=120_000` 默认超时（页面展示「AI 初审失败（已重试 1 次）：LLM 请求超时（120000ms…）」）。reviewer 调用显式传 `timeoutMs: 300_000`——只放宽初审这一处，notify 摘要 / QA 等其他 LLM 调用方预算小、维持默认不受影响。
- **测试**：worker 侧 `llm-rag.reviewer.spec.ts` 钉 `maxTokens` 的断言 800 → 2000；web 侧按本仓惯例（.vue 无渲染单测、接线用源码断言）在 `review-detail-wiring.spec.ts` 追加 unavailable 分支展示 `aiError`、且不再有写死「未配置引擎」文案的断言。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

（无——`unavailable` 的展示文案与输出预算均无 spec 级验收场景钉住，属实现层修复；`code-review-workflow` 主 spec 不涉及）

## Impact

- `apps/web/src/views/ReviewDetailView.vue`（`aiEmptyText` 一个分支）
- `apps/web/src/views/review-detail-wiring.spec.ts`（追加断言）
- `apps/worker/src/ai/llm-rag.reviewer.ts`（常量 + 注释）
- `apps/worker/src/ai/llm-rag.reviewer.spec.ts`（断言 800 → 2000）
- 运维面：修复部署后，存量 4 笔 unavailable 评审（23/24/25 等）由 admin（id=4）在评审页点「重新初审」重跑即可恢复；重试入口维持 admin 专用（用户已确认，零权限变更）。
