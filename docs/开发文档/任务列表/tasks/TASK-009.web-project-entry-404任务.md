# TASK-009 web-project-entry-404

> 本页是历史归档的登记页；完整原文见 `../res/TASK-009/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-009 |
| 日期 | 2026-09-24 |
| 状态 | 已完成（已归档） |
| 模块 | web |
| 来源 | `openspec/changes/archive/2026-09-24-web-project-entry-404` |
| 证据 | `任务列表/res/TASK-009/` |

## 概要

group-project-access 上线白名单后，普通用户（role=user）的 web 端存在两处体验缺口（权限与数据安全已由服务端闭环，本变更纯前端体验）：

## 范围

- apps/web `ProjectListView.vue`：操作列拆分——导入/同步按钮保持 admin-only，「详情」按钮对所有登录用户开放。
- apps/web 四个直连视图（ProjectDetailView / HistoryView / BrowseView / CommitDiffView）：项目解析失败（404 或名单过滤后 find 不到）时呈现统一的「项目不存在」空态（含返回项目列表链接），文案与服务端 404 同形口径一致（不区分「不存在」与「无权访问」）。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
