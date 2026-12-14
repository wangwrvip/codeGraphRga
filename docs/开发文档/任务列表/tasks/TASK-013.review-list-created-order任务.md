# TASK-013 proposal: review-list-created-order

> 本页是历史归档的登记页；完整原文见 `../res/TASK-013/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-013 |
| 日期 | 2026-09-28 |
| 状态 | 已完成（已归档） |
| 模块 | api/web/worker |
| 来源 | `openspec/changes/archive/2026-09-28-review-list-created-order` |
| 证据 | `任务列表/res/TASK-013/` |

## 概要

评审列表（`GET /reviews`，评审页数据源）当前按 `r.revision DESC` 排序——revision 是**项目内** SVN 修订号，只在单项目视图内可比。默认评审页不带项目过滤时跨项目混排，两个项目的修订号互不可比，列表顺序相对创建时间是乱的（后创建的评审可能排在前面），用户无法按时间线找到最新评审。

## 范围

- 评审列表查询排序口径改为**按创建时间倒序**（`created_at DESC`，最新在前），`id DESC` 作稳定 tiebreaker（同刻并列时分页稳定）。
- 过滤（projectId/status/mine/可见性）与分页语义不变；`total` 计数不受排序影响。
- web 侧零改动（列表直接消费 API `items` 顺序，无本地排序）。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
