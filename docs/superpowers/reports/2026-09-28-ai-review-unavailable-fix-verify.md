# 验证报告：ai-review-unavailable-fix

- change：ai-review-unavailable-fix（hotfix 预设，zh-CN）
- 验证模式：**light**（`comet state scale` 自判 full——17 变更文件超 8 阈值；手动覆盖为 light，理由：变更文件中 13 个为 change 脚手架/Comet 状态产物，实现面仅 4 文件（2 实现 + 2 测试）、0 delta spec、无跨模块协调）
- base：1bfc5a5（review-list-created-order 归档提交）→ HEAD 8e1bf44
- 验证时间：2026-09-28；**两轮验证**（第一轮 PASS 后用户以新失败证据打回：首轮部署重跑初审两轮全撞 120s 默认超时 → verify-fail 回 build 补 task 1.3 → 第二轮重验证）；verify_failures=1（远低于 3 次上限，自动闭环）

## Summary（第二轮，6 项轻量检查）

| # | 检查项 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | tasks.md 全部 `[x]` | ✓ | 3/3 勾选、0 未勾（含 verify 后追加的 1.3） |
| 2 | 改动文件与 tasks 一致 | ✓ | `git diff --stat 1bfc5a5...HEAD -- apps/ packages/` 恰为 4 文件：ReviewDetailView.vue（1 行）、llm-rag.reviewer.ts（预算+超时两常量）、两侧 spec；无越界改动 |
| 3 | 编译通过 | ✓ | `pnpm --filter @kb/worker build` nest build 绿（1.3 后实跑）；web build 第一轮已绿（本轮 web 零增量）；全仓 `pnpm -r build` 亦两跑同绿 |
| 4 | 相关测试通过 | ✓ | 两侧 spec **54/54**（1.3 后 fresh）；全量 `pnpm test:unit` **1107/1107**（109 文件，exit 0，已 record-check） |
| 5 | 无明显安全问题 | ✓ | 实现面 diff 仅文案模板串 + 两个数值常量 + 一个调用参数；无硬编码密钥、无 unsafe 操作（LLM KEY 探测全程不回显） |
| 6 | 代码审查策略 | off（跳过） | hotfix 默认 `review_mode: off`；跳过理由：改动为文案分支 + 数值常量 + 请求参数透传（`LlmChatRequest.timeoutMs` 既有字段），无控制流/权限/数据面变更，正确性由 RED→GREEN 断言钉死 |

## RED→GREEN 闭环（两处根因各自独立闭环）

| 根因 | RED（失败信息） | GREEN |
| --- | --- | --- |
| ① 写死「未配置引擎」文案 | wiring 断言：unavailable 行不含 `aiError`、源码仍含「未配置引擎」 | `ReviewDetailView.vue:140` `` `AI 初审不可用：${aiError ?? '原因未知'}` `` |
| ② 预算 3200 被 reasoning 撞满 | `expected 800 to be 2000` | `OUTPUT_BUDGET_TOKENS = 2000`（下发 8000） |
| ③ 120s 默认超时被 8000 长尾撞满（首轮部署后实测打回） | `expected undefined to be 300000` | `REQUEST_TIMEOUT_MS = 300_000`，`chat()` 显式传 `timeoutMs` |

## 端点实测（本 session，KEY 不回显）

- `max_tokens=8000` 初审形态请求：200、`finish_reason='stop'` 自然收尾、reasoning 4381 字符、completion 1380/8000——两轮探测 reasoning 3026→4381 波动，恰证长尾存在（3200 必撞、8000 余量足）。
- 预算-超时约束链：8000-token 非流式生成时长近 ×2.5，`LLM_REQUEST_TIMEOUT_MS=120_000` 全局默认（`constants.ts:70`）被撞满（用户实测两轮全超时）→ reviewer 请求级 `timeoutMs: 300_000` 收口，**只放宽初审**（notify 摘要下发 4096 / QA 流式等其他调用方维持 120s 默认，行为零变化）。
- BullMQ 侧无 job timeout/stalled 显式配置（默认锁续期），300s 长任务安全；两轮重试最坏 10 分钟，worker 并发 1 语义下可接受。

## 不做的事（守住边界）

- 重试按钮权限零变更：ai-bar 维持 `v-if="isAdmin"`、`POST /reviews/:id/ai-review` 维持 admin 专用（用户已确认）。
- 未动 `packages/llm-client` 的 `resolveMaxTokens`/`LLM_BUDGET_MULTIPLIER`/`LLM_REQUEST_TIMEOUT_MS`（服务其他调用方，面最小收口）。
- 未动 reviewer 重试逻辑与 `client.ts:184` 空 content 判定（行为正确）。

## 运维跟进（部署后）

存量 unavailable 评审（23/24/25 及首轮 300s 修复前重跑失败那笔）需重跑恢复：用 admin 账号（id=4）在评审页点「重新初审」（引擎选 llm-rag）。**worker 必须重启**加载 1.3 超时改动（dev 下 `pnpm dev:worker` 重启；容器面需重建）。

## 最终评估

无 CRITICAL/WARNING 阻断项；6 项全 PASS；两处约束链根因（预算+超时）均有独立 RED→GREEN 证据。**Ready for archive。**
