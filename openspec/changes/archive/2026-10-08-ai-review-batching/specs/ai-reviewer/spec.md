## MODIFIED Requirements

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

## ADDED Requirements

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
