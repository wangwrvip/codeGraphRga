# design：ai-review-unavailable-fix

## 修复方案（单一方案）

### D1 文案：unavailable 分支展示 `aiError`（与 failed 分支同构）

`ReviewDetailView.vue` 的 `aiEmptyText` computed：

```typescript
if (s === 'unavailable') return `AI 初审不可用：${detail.value?.review.aiError ?? '原因未知'}`;
```

- 与既有 `failed` 分支（`AI 初审失败：${aiError ?? '原因未知'}`）同构，语义仍是「不可用 ≠ 未配置」两个值分开。
- 「未配置引擎」是 unavailable 的**一种**真实原因（`llm-rag.reviewer.ts:49` 在 `llm===null` 时抛「未配置 LLM 端点」，T19 原样落 `ai_error`），展示 `aiError` 把它如实带出来——删写死文案不需要补特判。
- 数据面零新增：`GET /reviews/:id` 已回 `aiError`（failed 分支在用同一字段）。

### D2 预算：`OUTPUT_BUDGET_TOKENS` 800 → 2000

`llm-rag.reviewer.ts:14`，注释同步（`LlmClient` 适配层 `resolveMaxTokens = max(1024, budget×4)` → 下发 `max_tokens=8000`）。

- 依据：端点探测实测初审形态 completion 1903/3200，reasoning 3026 字符——3200 余量薄；×2.5 到 8000 覆盖 reasoning 长尾，结构化输出（content）稳定落在预算内。
- 不动 `packages/llm-client` 的 `resolveMaxTokens` 逻辑与 `LLM_BUDGET_MULTIPLIER`（该常量还服务其他调用方，且 `KB_LLM_MAX_TOKENS` 只影响 default、`req.maxTokens` 优先——改这一处常量是面最小的收口）。
- 上游接受度在 build 阶段用 curl 带 `x-opencode-session` 头、`max_tokens=8000` 的初审形态请求实测一次（探测方法与诊断期一致，KEY 不回显）。

### D3 超时联动：reviewer 传 `timeoutMs: 300_000`（verify 后新失败证据追加）

预算 800→2000（下发 3200→8000）后生成时长近乎 ×2.5，`client.ts:169` 的默认 deadline `LLM_REQUEST_TIMEOUT_MS=120_000`（`constants.ts:70`，硬编码无 env 覆盖）被长尾撞满——首轮部署后重跑初审两轮全超时（120s×2），仍落 unavailable。**预算与超时是同一约束链，必须一起放宽。**

- 收口面：`llm-rag.reviewer.ts` 加 `REQUEST_TIMEOUT_MS = 300_000` 并在 `chat()` 调用显式传 `timeoutMs`（`LlmChatRequest` 本就支持请求级覆盖）。**不改全局常量**——notify 摘要（`summary.ts`，下发 4096）/ QA（流式）等其他调用方预算小、120s 足够，行为零变化。
- BullMQ 侧无 job timeout/stalled 显式配置（默认锁续期），300s 长任务安全；reviewer 两轮循环最坏 2×300s=10 分钟，worker 并发 1 语义下可接受。
- 测试：spec 在 `maxTokens` 断言旁钉 `expect(call.timeoutMs).toBe(300_000)`（RED→GREEN：改前 `expected undefined to be 300000`）。

### 不做的事

- 重试按钮权限零变更：评审页「重新初审」入口（ai-bar）维持 `v-if="isAdmin"`，`POST /reviews/:id/ai-review` 维持 admin 专用（用户已确认）。
- 不改 reviewer 两轮重试逻辑、不改 `client.ts:184` 空 content 判定（行为正确：空 content 就是失败信号）。
- 无 delta spec（无 spec 级验收场景变化）。

### 测试设计

- **worker（既有用例改断言，RED→GREEN 载体）**：`llm-rag.reviewer.spec.ts:172-173` `expect(call.maxTokens).toBe(800)` → `toBe(2000)`，注释同步。先改断言跑出 RED，再改实现转 GREEN。
- **web（wiring spec 追加源码断言，本仓惯例）**：`review-detail-wiring.spec.ts` 追加一组——unavailable 分支模板串含 `aiError` 展示；反向断言 `detailSrc` 不再匹配写死的「未配置引擎」。
