# TASK-020 platform-logging 提案

> 本页是历史归档的登记页；完整原文见 `../res/TASK-020/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-020 |
| 日期 | 2026-09-30 |
| 状态 | 已完成（已归档） |
| 模块 | ops/api |
| 来源 | `openspec/changes/archive/2026-09-30-platform-logging` |
| 证据 | `任务列表/res/TASK-020/` |

## 概要

平台现在出了问题基本靠猜：worker 全部 ~80 处日志都是裸 `console.*`（`[ai] 任务…` 这种），**没有一条带时间**，`docker logs` 不加 `--timestamps` 就拼不出时间线；AI 初审从 job 开始到终态中间过程零日志，「为什么 `ai_state='unavailable'`」无从回答；`llm-client` 每次请求一条日志都没有，响应里的 `usage`（token 消耗）与 `finish_reason`（截断信号）完全没解析——8000 截断这类问题（ai-output-budget-env 的由来）当时只能靠反复实验定位。用户要求：多写日志方便定位问题（触发 AI 评审、LLM 通信记录等）、**每条日志带上时间**、除 AI 评审外其他流程也排查补齐。

## 范围

- **统一带时间戳 logger**：`packages/shared` 新增 `logInfo/logWarn/logError(tag, message)`，输出行格式 `YYYY-MM-DD HH:mm:ss.SSS [tag] message`（本地时区、毫秒）；worker ~80 处、api/mcp 18 处既有 `console.*` **全部迁移**，不再有裸 console 日志
- **LLM 通信元数据日志**：`llm-client` 每次请求完成记一条（model、下发 max_tokens、sessionId 前 8 位、耗时 ms、HTTP 状态、**usage 的 prompt/completion/total token 数**、**finish_reason 是否 length（截断信号）**）；失败记一条（sk- 掩码 + 200 字符响应体片段，沿用既有惯例）。31 处调用方（初审/notify 摘要/QA）自动全覆盖；**不落 prompt/响应全文**（含产品源码，敏感且单次 20KB+）
- **worker 全链路关键节点日志**：8 个队列处理器（sync/watch/impact/notify/review/review-timeout/commit-diff/ai-review）补 job 开始/结束、处理条数、耗时、降级/重试原因；AI 初审补全流程节点（diff 加载→context 检索→LLM 调用→解析→落库终态）
- **api/mcp 按需补点位**：QA 降级/缓存命中/429 并发拒绝、MCP 工具调用镜像、渠道测试发送结果、PAT 限流 429 等

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
