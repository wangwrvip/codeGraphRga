# platform-logging 设计说明

## 1. 统一 logger（packages/shared/src/logger.ts）

```ts
export function logInfo(tag: string, message: string): void;  // console.log
export function logWarn(tag: string, message: string): void;  // console.warn
export function logError(tag: string, message: string): void; // console.error
```

- **输出行格式**：`YYYY-MM-DD HH:mm:ss.SSS [tag] message`，例：`2026-09-30 14:05:00.123 [ai] 初审完成：review=9 state=done findings=2 耗时=45231ms`。tag 传裸名（`'ai'`），格式化时补 `[...]`；不显示级别字（warn/error 靠 console.warn/error 的 stderr 流区分，与既有行为一致）
- **时区**：`new Date()` 本地格式化。容器内默认 UTC——**刻意**与 `docker logs --timestamps`（UTC RFC3339）对齐，跨容器比对时间线不乱；要本地时间在 compose 设 `TZ`（文档注明，不改 compose 默认）
- **实现 ~15 行纯函数**，无 Nest 依赖（api/mcp/worker 三端共用，`index.ts` 桶导出）；沿用既有 `[ai]`/`[review]` tag 风格，迁移时把消息里的方括号前缀提为 tag 参数
- 单测 `logger.spec.ts`：用注入/固定时钟断言行格式（正则 `^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[ai\] `）与级别分流（spy console.log/warn/error）

## 2. llm-client 通信日志与 usage 解析（packages/llm-client/src/client.ts）

- **不引 @kb/shared 依赖**（llm-client 是底层包，保持零内部依赖）：包内自备同款私有 `tsLine()` 函数，**格式与 shared logger 逐字一致**——由 `client.spec.ts` 的行格式断言钉住（两份实现漂移会让日志时间线不齐）
- **`ChatCompletion` 补字段**（内部接口，只声明真正读到的）：
  ```ts
  choices?: Array<{ message?: {...}; finish_reason?: unknown }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
  ```
- **chat() 成功一条**：`[llm] chat 完成：model=qwen2.5-7b max_tokens=8000 session=a1b2c3d8 耗时=45231ms 状态=200 usage=3210/7938/11148 截断=false`
  - `max_tokens` 记**下发值**（resolveMaxTokens 放大后）；`session` 记 sessionId 前 8 位；`截断` = `choices[0].finish_reason === 'length'`（输出被预算切断的直接信号——8000 截断问题的关键观测量）；usage 缺省记 `-/-/-`
- **chat() 失败一条**：`[llm] chat 失败：…掩码后错误文本`（错误本身已含 HTTP 状态与 200 字符响应体片段，`maskSecrets`/`ERROR_EXCERPT_CHARS` 惯例不动）
- **chatStream() 完成一条**：耗时 + 增量段数（SSE 不保证回 usage，不强求）；失败同 chat
- **health() 不打日志**：T18 周期探活高频，常规打会刷屏；探活失败由上层降级/告警路径可观测
- 单测补：usage/finish_reason 解析进日志、失败日志含掩码（sk-\*\*\*）、行格式与 shared 一致

## 3. worker 全链路点位（新增，均走 logger）

| 链路 | 新增节点 |
|---|---|
| **ai-review.processor** | run 开始（review/project/engine/revision/force）；diff 加载（文件数/来源 cache 或 svn）；context 检索（条数/耗时）；解析（findings/dropped/重试次）；终态（ai_state/findings/总耗时） |
| llm-rag.reviewer / engine-registry / context-provider | 引擎选择与降级切换、重试（第 n 次）、fallback 副作用失败（既有 warn 迁移） |
| review.processor | runBatch 开始（project/revision 数）与结果（created/existing/skipped）；**enqueueAi 触发**（reviewId——用户点名的「触发 AI 评审日志」） |
| watch | 扫描轮（项目数/新提交数）、唤醒来源（tick/hook） |
| impact | 批次（revision 数/level 统计/耗时） |
| notify | 批次（聚合 revision 数/过滤后/各渠道结果/静默命中） |
| review-timeout | 提醒/升级触发（review/时长） |
| commit-diff | 落库（revision/文件数） |
| svn-sync | 关键阶段（迁既有 + 补结果行） |

原则：**正常路径一条开始一条结束**（含计数/耗时），中间只记影响判断的分支（降级/重试/静默/跳过）；错误路径既有 warn/error 迁移并确保关键上下文（jobId/project/revision）在场。

## 4. api/mcp 补点位 + 迁移

- api：QA 降级三级（重试/degraded/未找到）、缓存命中短路、429 并发拒绝；渠道 test 发送结果；既有 18 处 console 迁移（含已用 NestJS Logger 的不动——Logger 本身带时间戳，无需迁移，design 记录口径）
- mcp：三只读工具调用镜像一条（tool/user_id/ms，与审计 detail 白名单同字段——**不新增字段**，只是 stdout 化）

## 5. 迁移策略与验证

- 迁移是机械替换（`console.warn('[ai] xxx')` → `logWarn('ai', 'xxx')`），逐文件提交、每任务后跑定向 spec；既有 spec 里 `vi.spyOn(console, 'warn')` 的断言**不改语义**——logger 内部仍走 console.warn，spy 继续命中（消息文本里的前缀变化需同步改断言的 `toContain('[ai]')` 期望：迁移后 tag 在行首时间戳后，`toContain` 仍命中 `[ai]`）
- 全量验证：`pnpm test:unit` + `pnpm -r build`（shared 先行——worker 的 nest build 解析 @kb/shared dist 的教训）
- 文档：`docs/kb-platform/` 新增 `logging.md`（格式说明、时区口径、grep 建议、日志量预期）；deploy.md 无新 env 不动
