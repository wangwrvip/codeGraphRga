# platform-logging 任务清单

## 1. 统一 logger 基建

- [x] 1.1 `packages/shared/src/logger.ts`：`logInfo/logWarn/logError(tag, message)`，输出行 `YYYY-MM-DD HH:mm:ss.SSS [tag] message`（本地时区毫秒，级别分流 console.log/warn/error）；`index.ts` 桶导出；`logger.spec.ts` 断言行格式正则与级别分流
- [x] 1.2 `packages/llm-client/src/client.ts`：自备同款 `tsLine()`（与 shared 格式逐字一致）；`ChatCompletion` 补读 `usage`（prompt/completion/total_tokens）与 `choices[0].finish_reason`；chat/chatStream 完成日志（model/下发 max_tokens/session 前 8 位/耗时/状态/usage/截断信号；流式记耗时+增量段数）与失败日志（掩码错误）；`client.spec.ts` 补解析、掩码与行格式断言

## 2. worker AI 链路点位

- [x] 2.1 `apps/worker/src/ai/`：ai-review.processor（run 开始/diff 加载/context 检索/解析/终态）、llm-rag.reviewer（引擎重试）、engine-registry（降级切换/fallback 失败，既有 warn 迁移）、context-provider、ai-review-worker.service（既有 console 迁移 + job 终态失败上下文核对）
- [x] 2.2 `apps/worker/src/review/review.processor.ts`：runBatch 开始/结果（created/existing/skipped）、**enqueueAi 触发日志**（reviewId）；timeout.processor 提醒/升级触发日志

## 3. worker 其余链路点位

- [x] 3.1 `apps/worker/src/`（watch/impact/notify/commit-diff/sync 模块）：各 runBatch/处理函数补开始/结束（条数/耗时）与分支（降级/重试/静默/跳过）日志；review-files.store 与 backfill 既有 console 迁移

## 4. 既有日志全量迁移 + api/mcp

- [x] 4.1 worker 剩余既有 `console.*` 全量迁移到 logger（含各 worker.service/main.ts 启动行）；核对既有 spec 的 console spy 断言仍命中（tag 在行内保留 `[xx]` 形态）
- [ ] 4.2 api：QA 降级三级/缓存命中/429 拒绝、渠道 test 结果补点位，既有 console 迁移（NestJS Logger 文件不动）；mcp：三只读工具调用 stdout 镜像（与审计 detail 白名单同字段）

## 5. 文档与全量验证

- [ ] 5.1 `docs/kb-platform/logging.md`：格式说明、时区口径（容器 UTC 与 docker logs 对齐）、grep 建议、日志量预期
- [ ] 5.2 全量验证：`pnpm test:unit` 全绿 + `pnpm -r build`（shared 先行）退出码 0；`grep` 复核生产代码无残留裸 console 调用
