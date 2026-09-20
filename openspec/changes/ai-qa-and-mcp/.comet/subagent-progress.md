# ai-qa-and-mcp subagent 进度检查点（协调状态，恢复用；不替代 plan/OpenSpec checkbox）

- review_mode: standard（仅风险任务派每任务 reviewer，1 轮 review-fix 封顶；全部完成后 1 次最终轻量审查，CRITICAL/IMPORTANT 最多 1 轮修复复查）
- tdd_mode: tdd（implementer/修复 agent 必须先加载 test-driven-development，回报 RED/GREEN 证据）
- build_mode: subagent-driven-development（subagent_dispatch: confirmed）
- 分支: feature/20260920/ai-qa-and-mcp（isolation=branch 已绑定）

## 当前 task

- plan task 唯一文本: Task 1: 环境基线 + shared 配置/常量/SSE 事件契约 + @kb/kb-core 包骨架
- 映射 OpenSpec task: 无直接映射（基建任务；tasks.md 勾选分布在 T9/T14 等）
- 阶段: implementing
- 派发: Task 1 implementer（后台，显式 model: sonnet）
- 实现提交: 待报
- RED/GREEN 证据: 待报
- 风险信号自报: 待报
- 审查轮次: 0/1（风险任务才启用）
