# tasks：ai-review-unavailable-fix

## 1. 修复实现

- [x] 1.1 RED→GREEN：先改两侧测试断言（`llm-rag.reviewer.spec.ts` maxTokens 800→2000；`review-detail-wiring.spec.ts` 追加 unavailable 展示 aiError + 无写死「未配置引擎」文案断言）并实跑确认 RED（失败原因对应本 bug），再改实现（`ReviewDetailView.vue` unavailable 分支展示 `aiError`；`llm-rag.reviewer.ts` `OUTPUT_BUDGET_TOKENS` 800→2000 + 注释同步；curl 带 session 头实测 `max_tokens=8000` 端点接受度）转 GREEN，提交
- [x] 1.2 回归验证：全量单测 + web/worker 构建绿；提醒用户修复部署后用 admin 账号（id=4）对 23/24/25 点「重新初审」，提交
