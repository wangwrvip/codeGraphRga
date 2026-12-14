# platform-logging 提案

## Why

平台现在出了问题基本靠猜：worker 全部 ~80 处日志都是裸 `console.*`（`[ai] 任务…` 这种），**没有一条带时间**，`docker logs` 不加 `--timestamps` 就拼不出时间线；AI 初审从 job 开始到终态中间过程零日志，「为什么 `ai_state='unavailable'`」无从回答；`llm-client` 每次请求一条日志都没有，响应里的 `usage`（token 消耗）与 `finish_reason`（截断信号）完全没解析——8000 截断这类问题（ai-output-budget-env 的由来）当时只能靠反复实验定位。用户要求：多写日志方便定位问题（触发 AI 评审、LLM 通信记录等）、**每条日志带上时间**、除 AI 评审外其他流程也排查补齐。

## What Changes

- **统一带时间戳 logger**：`packages/shared` 新增 `logInfo/logWarn/logError(tag, message)`，输出行格式 `YYYY-MM-DD HH:mm:ss.SSS [tag] message`（本地时区、毫秒）；worker ~80 处、api/mcp 18 处既有 `console.*` **全部迁移**，不再有裸 console 日志
- **LLM 通信元数据日志**：`llm-client` 每次请求完成记一条（model、下发 max_tokens、sessionId 前 8 位、耗时 ms、HTTP 状态、**usage 的 prompt/completion/total token 数**、**finish_reason 是否 length（截断信号）**）；失败记一条（sk- 掩码 + 200 字符响应体片段，沿用既有惯例）。31 处调用方（初审/notify 摘要/QA）自动全覆盖；**不落 prompt/响应全文**（含产品源码，敏感且单次 20KB+）
- **worker 全链路关键节点日志**：8 个队列处理器（sync/watch/impact/notify/review/review-timeout/commit-diff/ai-review）补 job 开始/结束、处理条数、耗时、降级/重试原因；AI 初审补全流程节点（diff 加载→context 检索→LLM 调用→解析→落库终态）
- **api/mcp 按需补点位**：QA 降级/缓存命中/429 并发拒绝、MCP 工具调用镜像、渠道测试发送结果、PAT 限流 429 等

## Capabilities

### New Capabilities

- `observability`：平台日志的可观测性契约——统一时间戳格式、关键链路节点要求、LLM 通信元数据日志要求与安全边界（不落全文、掩码）

### Modified Capabilities

（无——各既有 capability 的功能行为不变，日志是横切增强，统一收敛到新 `observability` capability）

## Impact

- **代码**：`packages/shared`（新 logger.ts + 桶导出 + spec）、`packages/llm-client`（usage/finish_reason 解析 + 通信日志 + spec）、`apps/worker` 19 个含 console 的文件 + AI 链路文件补点位、`apps/api`/`apps/mcp` 若干文件补点位与迁移；预估 30+ 文件（用户已确认继续 tweak）
- **接口**：`chat()` 返回类型不变（仍是 `Promise<string>`），31 处调用方零改动；`ChatCompletion` 内部接口补读 `usage`/`finish_reason` 字段
- **运维**：无新环境变量（元数据级无开关）；容器内时区默认 UTC（与 `docker logs --timestamps` 对齐），需要本地时间可在 compose 设 `TZ`；日志量增加（每 LLM 请求 +1~2 行、每 job 数行）
- **安全**：沿用 `maskSecrets`（sk-\*\*\*）与 200 字符响应体截断；审计 detail 不落明文密码/证书的纪律不变（stdout 日志同理，不落凭据）
