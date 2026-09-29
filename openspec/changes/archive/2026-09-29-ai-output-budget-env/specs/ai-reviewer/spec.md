# Delta Spec: ai-reviewer

## ADDED Requirements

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
