# platform-logging 验证报告（full 模式）

- 日期：2026-09-30；分支：feature/20260929/web-ui-refresh；verify_mode: full（delta spec 存在，tweak 规则显式设置 + scale 评估同判 full）
- 验证依据：proposal.md / design.md / specs/observability/spec.md / tasks.md（9/9 勾选）+ 本会话新鲜执行的测试与构建证据

## Summary

| 维度 | 结论 |
| --- | --- |
| Completeness | 9/9 任务完成；3 个 Requirement 全部有实现与测试证据 |
| Correctness | 6/6 Scenario 覆盖（1 处 WARNING 级缺口已按 verify-fail→build→修复闭环补齐） |
| Coherence | design §1–§5 决策逐条遵循；delta spec 与 design 无矛盾 |

## Completeness

- tasks.md 9/9 `[x]`（提交 06e0f3f…71e50a5，含 verify 修复 0e67f40），工作区干净
- Requirement 1（统一时间戳）→ `packages/shared/src/logger.ts` + `index.ts` 桶导出 + `logger.spec.ts`
- Requirement 2（关键链路节点）→ 2.1/2.2/3.1/4.1/4.2 覆盖 8 个处理器 + worker.service 层
- Requirement 3（LLM 通信元数据）→ `packages/llm-client/src/client.ts`（usage/finish_reason 解析 + llmLog）+ `client.spec.ts`

## Correctness（Scenario 逐条）

1. **统一 logger 输出行格式** — `logger.spec.ts:28-30` 以正则 `^\d{4}-…\.\d{3} \[ai\] ` 断言三级别分别走 console.log/warn/error（断言原文本会话核对）。
2. **既有日志全部迁移** — 本会话 grep `console.(log|warn|error)` 于 apps/{api,worker,mcp}/src 生产代码：零真实调用残留（仅 2 处为 `node -e "console.log(...)"` 密钥生成指引的**字符串字面量**；NestJS Logger 三文件按 spec 豁免未动）。
3. **AI 初审全流程可追溯** — 开始 `ai-review.processor.ts:138`（评审/项目/r/引擎/force）；diff 加载 `ai-review-worker.service.ts:223`（缓存 N 个文件）与实时拉取两行（来源/原因 + **N 个文件**，本报告 verify 修复轮补齐回退分支文件数）；context `:177`（条数/耗时）；解析/终态 `:184`（findings/总耗时）、`:259`（unavailable 原因）；review 侧触发 `review.processor.ts:255`（触发 AI 初审：reviewId 已入队）。
4. **各处理器批次有始有终** — notify:210/246、impact:95/128（finally 覆盖降级提前返回）、watch:264/319/332/335（扫描/发现/重放/去重）、review-timeout:60/67/88、svn-sync/commit-diff（3.1 落地）；错误行均带 jobId/project/batchId 上下文。
5. **成功请求记录用量与截断信号** — `client.ts:214-218`：model/下发 max_tokens/session 前 8 位/耗时/HTTP 状态/usage prompt/completion/total（缺省 `-/-/-`）/`截断=finish_reason==='length'`；`client.spec.ts:289-329` 逐项断言。
6. **失败请求脱敏 / 探活不打日志** — 失败行 `:223/:298` 走 `errorText`（maskSecrets + 200 字符截断，`client.spec.ts:189` 断言 `sk-***`）；`health()` 内 `llmLog` 出现次数 grep=0。

### 已修复的验证发现

- **[WARNING→已修复]** diff 实时拉取回退分支（老评审/库存截断路径）日志只有来源与原因、无文件数，Scenario 3「diff 加载结果（文件数）」未逐字满足 → verify-fail 回 build，补 `diff 实时拉取完成：N 个文件` 与缓存命中行同口径（0e67f40；定向 116 测试 + worker build exit 0 重验）。

## Coherence

- logger 实现与 design §1 一致：纯函数、pad 补零不依赖 Intl、无 Nest 依赖、tag 裸名格式化补 `[...]`、级别不进文本。
- llm-client 保持零内部依赖：自备 `tsLine()`，`client.spec.ts:289` 断言行首时间戳与 shared logger 同款（两份实现漂移会被测试钉住）。
- `chat()` 签名 `Promise<string>` 不变（client.ts:192），31 处调用方零改动（git 提交区间未触及任何调用方）。
- 迁移未动 NestJS Logger 文件（channel-test.runner 仅以 NestJS `logger.log` 补渠道测试成功点位，符合 design「已用 Logger 的不迁移」口径）。
- 既有 spec 的 console spy 断言不改语义：logger 保留 `[tag]` 于消息内且仍走 console.warn——1166 全量绿佐证。
- delta spec 与 design 无矛盾；无 Spec 漂移（build 期间未改 delta spec）。

## 验证证据（本会话新鲜执行）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 全量单测 | `pnpm test:unit` | 115 files / **1166 passed**，exit 0 |
| 全仓构建 | `pnpm -r build`（shared 拓扑序先行） | 10/10 包 Done，exit 0 |
| 迁移复核 | grep `console.(log\|warn\|error)` apps 三端生产代码 | 零真实调用残留 |
| verify 修复定向 | `pnpm vitest run apps/worker/src/ai` + `pnpm --filter @kb/worker build` | 116 passed；exit 0 |

## 最终评估

无 CRITICAL / IMPORTANT 遗留。**通过，可进入归档确认。**
