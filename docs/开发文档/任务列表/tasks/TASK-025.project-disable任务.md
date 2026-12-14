# TASK-025 project-disable Proposal

> 本页是历史归档的登记页；完整原文见 `../res/TASK-025/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-025 |
| 日期 | 2026-10-19 |
| 状态 | 已完成（已归档） |
| 模块 | api/web |
| 来源 | `openspec/changes/archive/2026-10-19-project-disable` |
| 证据 | `任务列表/res/TASK-025/` |

## 概要

平台以固定间隔轮询每个项目的 SVN 提交（`projects.watch_interval_sec`，未配置回落全局默认 60s）。`watch-scheduler.service.ts` 的 `reconcileAll` 无条件为**每一个** projects 行建立 repeatable 调度，`watch.processor.ts` 的 `runProjectWatch` 每轮都真的去 `svn log`——因此项目一旦停止维护，这条链路仍会永远跑下去。当前库里的项目 4/6 就是活证据：它们已无人维护，却仍在每 60s 产生一轮真实空转（svn 调用 + 审计行 + 潜在的终态失败告警），既浪费 SVN 带宽与 worker 时钟，又把真正的异常淹没在噪声里。

## 范围

- **项目停用/恢复（可逆，不是删除）**：`projects` 新增可空列 `disabled_at TIMESTAMPTZ`——`NULL` = 启用中，非 `NULL` = 已停用并记录停用时刻。`PATCH /admin/projects/:id` 新增停用/恢复字段，**仅 admin**（进 `INFRA_FIELDS` 分级闸）。不做硬删除：`commits`/`reviews`/`sync_events` 等外键与历史数据必须保留。
- **停用即停止一切自动活动**：① 调度对账不再为停用项目建立 repeatable 调度（已有调度会被对账按 key 删除）；② `runProjectWatch` 入口加停用闸门——这是轮询与 post-commit hook 唤醒的**唯一汇合点**，hook 唤醒因此一并兜住；③ 三个手动触发（`POST /admin/projects/:id/import|sync|reindex`）对停用项目返回 409；④ 已排定的评审超时提醒/升级任务对停用项目静默（不提醒、不升级，也**不**改评审状态）。
- **读侧保持可用但明示已停用**：停用**不**阻断检索/浏览/历史/问答/MCP 的读访问——索引是冻结而非失效，「停止维护」不等于「数据不可读」。停用状态由**项目资源本身**承载（`ProjectViewDto.disabledAt`、MCP 项目元信息）：web 项目列表标注并默认折叠已停用项目、项目详情页显示「已停用」与停用/恢复按钮；问答面在既有 SSE `notice` 事件流里补一条已停用提示，避免把冻结索引的答案当成当前事实。
- **审计**：停用/恢复写审计（`AuditKind` 新增成员，detail 白名单 `{action, actor:{id,username,role}, reason?}`），管理端「同步事件」时间线因此能回答「谁在什么时候因为什么停的」。
- **不动**：`PROJECT_STATUS` 语义（`creating|syncing|ready|error`）与 `projects.status` 的写入归属（那是同步管道的）；`products.status` 的既有「停用」（**已知缺陷**，见 Impact）；SVN 凭据加密与掩码纪律；项目创建/删除；`products/` 只读原则；新增 `KB_*` 环境变量（本 change 不需要）。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
