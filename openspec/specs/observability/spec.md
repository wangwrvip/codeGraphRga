# observability Specification

## Purpose
TBD - created by archiving change platform-logging. Update Purpose after archive.
## Requirements
### Requirement: 平台日志统一携带时间戳

平台各进程（worker/api/mcp）输出的运行日志**每条 MUST 携带时间戳**，格式统一为 `YYYY-MM-DD HH:mm:ss.SSS [tag] message`（本地时区、毫秒、模块 tag）。仓库内不得再新增无时间戳的裸 `console.*` 日志调用（测试文件除外）。

#### Scenario: 统一 logger 输出行格式

- **WHEN** 任何模块调用 `@kb/shared` 导出的 `logInfo/logWarn/logError(tag, message)`
- **THEN** 输出行匹配 `^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[<tag>\] <message>`，且 info/warn/error 分别经 `console.log/warn/error` 输出

#### Scenario: 既有日志全部迁移

- **WHEN** 在 `apps/worker/src`、`apps/api/src`、`apps/mcp/src` 的生产代码中检索 `console.(log|warn|error)`
- **THEN** 不存在未迁移的裸 console 日志调用（已使用 NestJS `Logger` 的文件除外——其输出本身带时间戳，保持不动）

### Requirement: 关键链路节点日志

worker 各队列处理器（svn-sync/svn-watch/commit-impact/commit-notify/commit-review/review-timeout/commit-diff/ai-review）在关键节点 MUST 输出带上下文标识的日志，使「一批提交从同步到 AI 初审的完整旅程」可以仅凭日志重建时间线。

#### Scenario: AI 初审全流程可追溯

- **WHEN** 一次 ai-review job 执行（无论成功、降级还是失败）
- **THEN** 日志至少覆盖：job 开始（review/project/engine/revision）、diff 加载结果（文件数）、context 检索结果（条数/耗时）、解析结果（findings 数/重试次数）、终态（ai_state/总耗时）；且「评审入队触发 AI 初审」这一步在 review 侧有对应日志

#### Scenario: 各处理器批次有始有终

- **WHEN** 任一处理器的 runBatch/处理函数执行
- **THEN** 正常路径有开始与结束日志（含处理条数与耗时），中间分支（降级/重试/静默/跳过）各有一条说明原因的日志；错误日志必须携带可定位上下文（jobId/project/revision 至少其一）

### Requirement: LLM 通信元数据日志

`llm-client` 的每次非流式/流式请求 MUST 输出一条元数据级完成日志；失败请求 MUST 输出一条经脱敏的错误日志。**日志不得包含 prompt 或响应正文全文**（含产品源码，敏感），失败时只允许掩码后的 200 字符响应体片段。

#### Scenario: 成功请求记录用量与截断信号

- **WHEN** `chat()` 成功返回
- **THEN** 日志包含：model、下发 max_tokens、sessionId 前 8 位、耗时 ms、HTTP 状态；当响应携带 `usage` 时记录 prompt/completion/total token 数，当 `choices[0].finish_reason === 'length'` 时记录截断信号（true）

#### Scenario: 失败请求脱敏

- **WHEN** `chat()`/`chatStream()` 抛错或收到非 2xx
- **THEN** 失败日志包含 HTTP 状态与截断响应体片段，且片段中的 `sk-` 密钥已掩码为 `sk-***`；不含 prompt/响应全文

#### Scenario: 探活不打常规日志

- **WHEN** `health()` 周期探活（无论成败）
- **THEN** 不产生常规日志行（高频探活会刷屏；探活失败的可观测性由上层降级/告警路径承担）

