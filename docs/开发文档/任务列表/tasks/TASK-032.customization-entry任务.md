# TASK-032 customization-entry

> 本页是历史归档的登记页；完整原文见 `../res/TASK-032/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-032 |
| 日期 | 2026-10-26 |
| 状态 | 已完成（已归档） |
| 模块 | api/web |
| 来源 | `openspec/changes/archive/2026-10-26-customization-entry` |
| 证据 | `任务列表/res/TASK-032/` |

## 概要

定制台账（customization-ledger）的写入面挂在项目维度（/admin/projects/:id/...，需项目白名单），而实际的定制管理人员**没有任何项目访问权限**，且他只掌握三件事：定制号、产品型号、定制日期。他需要在不接触任何项目的前提下完成定制的新增与自己条目的维护；同时他的认知里没有"项目"这个概念，只有设备型号（如 fgv100 下的 f9164-v200v2、f9164-v200、NVR120），需要"选型号 → 自动落到对应项目台账"的一跳。

## 范围

- 平台新增第三档角色 `customizer`（专职定制录入员）：users.role 扩档、用户管理页可建号；现有 `@Roles('admin','user')` 的项目侧接口天然将其隔离（403/404），零白名单
- 项目登记设备型号：`projects.models TEXT[]`（迁移 0017），管理员在项目详情页维护（同停用/凭据的 admin-only 口径）；型号下拉数据 = 跨项目聚合登记型号（排除停用项目，同名带项目名消歧）
- 顶层 `/customizations` 端点族（不挂 admin/projects、无 ProjectAccessGuard，`@Roles('admin','customizer')`）：GET models（下拉数据）/ POST 创建（型号→项目解析，写 created_by）/ GET mine（我的条目，跨项目）/ PUT :cid（仅编辑自己创建的）
- `customizations.created_by`（迁移 0017，存量 NULL）：录入员的唯一可见与可编辑边界；命中停用项目 409、未登记型号 400、撞三元组 409、他人条目 404 同形
- web 新增 `/customization-entry` 录入页（「协作」组菜单）：设备型号下拉 + 定制号 + 日期必填、属性与文档关联可空后补、「我的条目」列表与编辑（无修订关联、无 CSV、无全局浏览）
- 项目侧台账页行为完全不变；文档 docs/kb-platform/customization-ledger.md 扩节 + 用户指南

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
