## Why

定制台账（customization-ledger）的写入面挂在项目维度（/admin/projects/:id/...，需项目白名单），而实际的定制管理人员**没有任何项目访问权限**，且他只掌握三件事：定制号、产品型号、定制日期。他需要在不接触任何项目的前提下完成定制的新增与自己条目的维护；同时他的认知里没有"项目"这个概念，只有设备型号（如 fgv100 下的 f9164-v200v2、f9164-v200、NVR120），需要"选型号 → 自动落到对应项目台账"的一跳。

## What Changes

- 平台新增第三档角色 `customizer`（专职定制录入员）：users.role 扩档、用户管理页可建号；现有 `@Roles('admin','user')` 的项目侧接口天然将其隔离（403/404），零白名单
- 项目登记设备型号：`projects.models TEXT[]`（迁移 0017），管理员在项目详情页维护（同停用/凭据的 admin-only 口径）；型号下拉数据 = 跨项目聚合登记型号（排除停用项目，同名带项目名消歧）
- 顶层 `/customizations` 端点族（不挂 admin/projects、无 ProjectAccessGuard，`@Roles('admin','customizer')`）：GET models（下拉数据）/ POST 创建（型号→项目解析，写 created_by）/ GET mine（我的条目，跨项目）/ PUT :cid（仅编辑自己创建的）
- `customizations.created_by`（迁移 0017，存量 NULL）：录入员的唯一可见与可编辑边界；命中停用项目 409、未登记型号 400、撞三元组 409、他人条目 404 同形
- web 新增 `/customization-entry` 录入页（「协作」组菜单）：设备型号下拉 + 定制号 + 日期必填、属性与文档关联可空后补、「我的条目」列表与编辑（无修订关联、无 CSV、无全局浏览）
- 项目侧台账页行为完全不变；文档 docs/kb-platform/customization-ledger.md 扩节 + 用户指南

## Capabilities

### New Capabilities
- `customization-entry`: 专职录入能力——customizer 角色语义、项目设备型号登记与下拉解析、顶层四端点的权限/边界（归属、停用、冲突、同形 404）、录入页形态与「我的条目」边界

### Modified Capabilities
- `customization-ledger`: 条目新增 `created_by` 归属字段（存量 NULL=项目侧维护）；写入路径新增全局面（复用归一/校验/审计逻辑）；读侧项目台账不受影响

## Impact

- affected: packages/db（迁移 0017 + 两 entity 列）、packages/shared（角色类型若涉及）、apps/api（users 角色扩档 + 新 customization-entry 模块 + projects PATCH 扩 models + 复用 customizations service）、apps/web（新页面 + 用户管理角色下拉 + 项目详情型号登记卡 + 菜单）、docs
- 兼容性：纯增量；customizer 对既有全部端点的可达性收紧（原本 user 才能进的它进不去，这是设计目标而非回归）
- 风险：角色扩档触碰全局 RolesGuard 语义——需回归既有 admin/user 端点对 customizer 的拒绝
