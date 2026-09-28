# 验证报告：ai-review-unavailable-fix

- change：ai-review-unavailable-fix（hotfix 预设，zh-CN）
- 验证模式：**light**（`comet state scale` 自判 full——17 变更文件超 8 阈值；手动覆盖为 light，理由：17 文件中 13 个为 change 脚手架/Comet 状态产物，实现面仅 4 文件（2 实现 + 2 测试）、2 任务、0 delta spec、无跨模块协调，远低于轻量阈值）
- base：1bfc5a5（review-list-created-order 归档提交）→ HEAD 3d79d2e（2 commits）
- 验证时间：2026-09-28；verify_failures=0

## Summary（6 项轻量检查）

| # | 检查项 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | tasks.md 全部 `[x]` | ✓ | 2/2 勾选、0 未勾 |
| 2 | 改动文件与 tasks 一致 | ✓ | `git diff --stat 1bfc5a5...HEAD -- apps/ packages/` 恰为 4 文件：ReviewDetailView.vue（1 行）、llm-rag.reviewer.ts（常量+注释）、两侧 spec；无越界改动 |
| 3 | 编译通过 | ✓ | `pnpm --filter @kb/web build` ✓ built in 7.44s；`pnpm --filter @kb/worker build` nest build 绿（verify 阶段独立实跑；全仓 `pnpm -r build` 亦在 task 1.2 与 build guard 两跑同绿） |
| 4 | 相关测试通过 | ✓ | 两侧 spec verify 阶段 fresh 重跑 **54/54**；全量 `pnpm test:unit` **1107/1107**（109 文件，基线 1106 + 新增 1，exit 0，已 record-check） |
| 5 | 无明显安全问题 | ✓ | 实现面 diff 仅一行模板串 + 一个数值常量；无硬编码密钥、无 unsafe 操作（LLM KEY 探测全程不回显） |
| 6 | 代码审查策略 | off（跳过） | hotfix 默认 `review_mode: off`；跳过理由：改动为 1 行文案分支 + 1 个数值常量，无控制流/权限/数据面变更，正确性由 RED→GREEN 断言钉死（见下） |

## RED→GREEN 闭环（根因消除证据）

- **RED**（先改断言后改实现）：`llm-rag.reviewer.spec.ts` maxTokens `expected 800 to be 2000` 失败；`review-detail-wiring.spec.ts` unavailable 行不含 `aiError` / 源码仍含「未配置引擎」失败——2 例失败精确对应本 bug。
- **GREEN**：实现落地后同两文件 54/54 全绿。

## 修复面核对（对照 proposal/design）

| 目标 | 实现 | 验证 |
| --- | --- | --- |
| unavailable 文案展示 aiError（与 failed 同构） | `ReviewDetailView.vue:140` `` `AI 初审不可用：${aiError ?? '原因未知'}` `` | wiring 断言钉 unavailable 行含 aiError、全文件无「未配置引擎」 |
| OUTPUT_BUDGET_TOKENS 800→2000（下发 8000） | `llm-rag.reviewer.ts:14` = 2000，注释同步 | spec 断言 `maxTokens` toBe(2000) |
| 端点对 8000 接受度 | curl 带 `x-opencode-session` 头实测（KEY 不回显） | 200、`finish_reason='stop'` 自然收尾、reasoning 4381 字符、completion 1380/8000——恰证长尾存在（上轮探测 reasoning 3026，本轮 4381，3200 必撞、8000 余量足） |

## 不做的事（守住边界）

- 重试按钮权限零变更：ai-bar 维持 `v-if="isAdmin"`、`POST /reviews/:id/ai-review` 维持 admin 专用（用户已确认）。
- 未动 `packages/llm-client` 的 `resolveMaxTokens`/`LLM_BUDGET_MULTIPLIER`（服务其他调用方，面最小收口）。
- 未动 reviewer 重试逻辑与 `client.ts:184` 空 content 判定（行为正确）。

## 运维跟进（部署后）

存量 4 笔 `ai_state='unavailable'` 评审（23/24/25 等）需重跑才会恢复：用 admin 账号（id=4）在评审页点「重新初审」（引擎选 llm-rag）。dev api 需重启才能加载 worker/web 改动。

## 最终评估

无 CRITICAL/WARNING 阻断项；6 项全 PASS。**Ready for archive。**
