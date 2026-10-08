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
AI 初审意见 SHALL 以预填评论形式呈现并显著标注"AI 生成（引擎名）"；AI SHALL NOT 变更评审状态（approve/reject 仅限人工）；初审终态 SHALL 三态区分：全部成功为 `done`、分批下部分批次失败为 `partial`（成功批次意见照常落库并标注部分完成）、不可用为 `unavailable`；`unavailable` 不阻塞评审流程，`partial` 同样不阻塞。

#### Scenario: AI 无状态变更权
- **WHEN** AI 初审完成（含分批评审）
- **THEN** 评审状态保持 pending，等待人工终审

#### Scenario: 引擎故障降级
- **WHEN** LLM 服务或 claude CLI 不可用（全部批次失败）
- **THEN** 评审正常创建与流转，页面标注"AI 初审不可用"，管理员收到告警

#### Scenario: 部分批次失败
- **WHEN** 分批评审中第 x/N 批失败、其余批次成功
- **THEN** 成功批次的意见照常落库展示，`ai_state='partial'` 并标注「部分完成（第 x/N 批失败）」，评审流转不受影响

#### Scenario: 部分完成后手动重跑
- **WHEN** `ai_state='partial'` 的评审被手动重跑（force 或指定引擎）
- **THEN** 该引擎旧意见整组替换，批次与 `ai_state` 按本次重跑重新计算（不再保留上一轮 partial 标注）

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

### Requirement: 大提交分批评审
当摊平 diff 总量超过单批阈值时，系统 SHALL 按文件路径排序贪心装箱将变更文件拆分为多个批次，逐批调用 AI 引擎并合并意见；未超过阈值时 SHALL 保持现有单次调用路径不变。分批逻辑 SHALL 对两引擎（`llm-rag` / `claude-headless`）统一生效，引擎接口不变。

#### Scenario: 小提交零影响
- **WHEN** diff 总量不超过单批阈值
- **THEN** 走现状单次调用路径，行为与分批能力引入前完全一致

#### Scenario: 大提交分批全成功
- **WHEN** diff 总量超过单批阈值且所有批次初审成功
- **THEN** 各批次意见合并落库（`ai_state='done'`），评审页提示「改动较大，AI 分 N 批评审」

#### Scenario: 同目录文件同批
- **WHEN** 装箱拆批时同一目录下的多个文件
- **THEN** 它们尽可能落在同一批次（路径排序贪心装箱），保持头文件与实现文件的跨文件推理上下文

#### Scenario: 单批阈值沿用现有预算变量
- **WHEN** 运维调整 `KB_AI_DIFF_BUDGET`（原「diff 截断上限」）并重启 worker
- **THEN** 该值作为单批阈值生效：不超过它的提交行为不变，超过它的提交按新值分批；两引擎口径一致

### Requirement: 批数上限与未覆盖标注
分批评审 SHALL 设批数上限（环境变量可配，默认 4）；超过上限的文件 SHALL 标记「未覆盖」并在评审页明示，SHALL NOT 静默丢弃。

#### Scenario: 超大提交达上限
- **WHEN** 单笔提交（如整目录导入）装箱后批数超过上限
- **THEN** 仅评审前 N 批，超出文件在评审页标注「未覆盖 X 个文件」，调用次数与时长被上限兜住

#### Scenario: 上限可配置
- **WHEN** 运维在 `.env` 调整批数上限并重启 worker
- **THEN** 分批评审按新上限执行；未配置时回退默认值 4

