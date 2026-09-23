# group-project-access — subagent 派发检查点（Comet build / SDD）

- 更新时间: 2026-09-23
- 阶段: build（build_mode=subagent-driven-development, tdd, review=standard, isolation=current/main）
- 计划: docs/superpowers/plans/2026-09-23-group-project-access.md（14 任务）
- SDD workspace: .superpowers/sdd/2026-09-23-group-project-access/
- 设计期产物提交: ead5eb5

## 当前状态

- stage: implementing（Task 10 DONE_WITH_CONCERNS 处理中：scoped 修复 qa-session.service 过滤回归，修复后勾选并派 Task 11）
- 已完成: Task 1-9；Task 9（8527857/勾选 9a55b27，3 偏差裁成立，tasks.md 3.4 闭环）
- 已完成: Task 1-7；Task 7（c0141f8/勾选并 amend，复审双 PASS 0 发现）
- 注: T7/T9 同文案 Step 2 导致 task-checkoff 唯一性冲突——已将 T7 标题改为「Step 2: 跑测试（Task 7）」消歧（后续任务勾选注意用唯一 canonical）

## 任务记录

| 任务 | 状态 | 提交 | 风险信号 | reviewer | 备注 |
|---|---|---|---|---|---|
| 1 migration project_user_access | 完成 | 6100e66 / 勾选 ed7a482 | schema 迁移（命中） | PASS/PASS 0 发现 | RED/GREEN=migrate+revert 往返（ledger ruling） |
| 2 kb-core 判定核心 | 完成 | 64f1e10 / 勾选 ea7c617 | 授权核心+公共契约（命中） | PASS/PASS 0 发现 | 1004/1004，契约供 T3-T8 消费 |
| 3 GET /projects 过滤 | 完成 | aefc43d / 勾选 9631384 | 授权面（命中） | PASS/PASS（3 MINOR 记档） | M3 未用 import 留最终审查 |
| 4 ProjectAccessGuard+6 控制器 | 完成 | 8183dc8 / 勾选 3c83303 | 授权面+DWC（命中） | PASS/PASS 0 发现 | 守卫用 HttpException 保逐字同形；tasks.md 3.2 待 T5 |
| 5 reviews/qa-sessions/subscriptions | 完成 | 8e63973 / 勾选 4f82697 | 授权面（命中） | PASS/PASS（3 MINOR 记档） | tasks.md 3.2 闭环 |
| 6 名单管理 API | 完成 | 21ad9dd / 勾选 ac133a9 | 公共契约+事务级联（命中） | PASS/PASS（TOCTOU 记档） | tasks.md 2.1/2.2 闭环 |
| 7 名单管理集测 | 完成 | c0141f8 / 勾选 | 测试任务 | PASS/PASS 0 发现 | 11 用例全覆盖，敏感键扫描过 |
| 8 MCP 拦截 | 完成 | f2d36b7+997bff0 / 勾选 2a4ebbb | 授权面+公共契约（命中） | FAIL→修复→PASS | tasks.md 3.3 闭环 |
| 9 REST 拦截矩阵集测 | 完成 | 8527857 / 勾选 9a55b27 | 测试任务+DWC | PASS/PASS（3 偏差裁成立） | MINOR 可选强化不要求 |
| 10 既有夹具适配 | 实现完（db62e0d），DONE_WITH_CONCERNS 修复中 | db62e0d | 无风险信号→命中 DONE_WITH_CONCERNS | — | qa 11/12；用例 9 红=T5 回归（qa-session :78-79 丢精确过滤）；scoped 修复已派 |
