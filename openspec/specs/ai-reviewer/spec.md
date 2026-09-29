# ai-reviewer Specification

## Purpose
TBD - created by archiving change svn-commit-notify-review. Update Purpose after archive.
## Requirements
### Requirement: AI 初审引擎抽象
系统 SHALL 定义 AIReviewer provider 接口（输入：diff、影响面、相关源码上下文；输出：结构化初审意见列表），至少提供两个实现：内网 LLM（默认，单轮 RAG）与 Claude Code headless（可选，`claude -p` 或 Agent SDK，配置 codegraph MCP 使其可自主查代码）；引擎选择 SHALL 为平台配置项，Claude headless 模式 SHALL 明确标注其出网代理与认证前置。

#### Scenario: 默认引擎初审
- **WHEN** 新评审创建且启用 AI 初审
- **THEN** 内网 LLM 引擎产出结构化意见（问题点/建议/置信标注），挂到评审页

#### Scenario: 切换 headless 引擎
- **WHEN** 管理员配置引擎为 claude-headless 并完成代理/认证配置
- **THEN** 初审由 Claude Code 以 codegraph MCP 自主检索代码后产出，页面上标注引擎来源

### Requirement: AI 意见的边界
AI 初审意见 SHALL 以预填评论形式呈现并显著标注"AI 生成（引擎名）"；AI SHALL NOT 变更评审状态（approve/reject 仅限人工）；初审失败或超时 SHALL 降级为"无 AI 意见"，不阻塞评审流程。

#### Scenario: AI 无状态变更权
- **WHEN** AI 初审完成
- **THEN** 评审状态保持 pending，等待人工终审

#### Scenario: 引擎故障降级
- **WHEN** LLM 服务或 claude CLI 不可用
- **THEN** 评审正常创建与流转，页面标注"AI 初审不可用"，管理员收到告警

### Requirement: 初审输出预算与请求超时可配置

`llm-rag` 初审引擎的 LLM 输出预算与请求超时 MUST 支持通过环境变量配置：
`KB_AI_OUTPUT_BUDGET_TOKENS`（worker，默认 2000，适配层仍按既有倍数放大后下发 max_tokens）
与 `KB_AI_REQUEST_TIMEOUT_MS`（worker，默认 300000ms，仅作用于初审这一处 LLM 调用）。
未设置或设非法值时 MUST 回退默认值（行为与引入前一致）。

#### Scenario: 调大输出预算

- **WHEN** 运维在服务器 `.env` 设 `KB_AI_OUTPUT_BUDGET_TOKENS=3000` 并重启 worker
- **THEN** 初审调用下发的 `max_tokens` 按适配层既有放大倍数随新预算放大（3000 → 12000），不再被原 8000 上限截断
- **AND** 其余 LLM 调用方（notify 摘要、QA）的预算不受影响

#### Scenario: 同步放宽请求超时

- **WHEN** 预算调大后生成时长变长，运维设 `KB_AI_REQUEST_TIMEOUT_MS=600000`
- **THEN** 初审 LLM 请求的超时上限按该值生效，避免长生成被 300s 默认值截断

#### Scenario: 未配置时行为不变

- **WHEN** 两个环境变量均未设置（或设了非正整数）
- **THEN** 预算回退 2000（下发 max_tokens=8000）、超时回退 300000ms，与引入本配置前的行为完全一致

#### Scenario: 非法值回退默认

- **WHEN** `KB_AI_OUTPUT_BUDGET_TOKENS=abc`（非正整数）
- **THEN** 配置层按既有预算校验口径回退默认 2000，worker 正常启动、初审照常执行

