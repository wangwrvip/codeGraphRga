# Brainstorm Summary

- Change: customization-entry
- Date: 2026-10-26

## 确认的技术方案

（本会话三轮 AskUserQuestion + v3 定稿确认。）

- 第三档角色 customizer（用户明确选择专用角色而非全员开放）；users.role 无 CHECK 约束 ⇒ 扩档零迁移，改 shared USER_ROLES/UserRole + api auth 三处守卫类型 + assertRole + web 角色下拉
- projects.models TEXT[]（管理员经 PATCH INFRA_FIELDS 口径登记，归一同台账 models）；型号=项目下设备型号（f9164-v200v2 粒度），下拉消灭拼写变体
- 顶层 /customizations 四端点（@Roles('admin','customizer')，无 ProjectAccessGuard）：models 聚合排停用同名消歧 / POST 解析型号→项目（未登记 400、多命中须 projectId、停用 409）复用 customizations.service 创建+审计+写 created_by / mine 只看自己 / PUT 仅自己（他人 404 同形）
- customizations.created_by INTEGER NULL（迁移 0017 与 projects.models 同笔）；存量 NULL=项目侧维护；admin 用全局面也只看自己创建
- web /customization-entry（「协作」组，admin/customizer 可见）：下拉+必填三项+可空属性文档+我的条目编辑；无修订/无 CSV/无全局浏览

## 关键取舍与风险

- customizer 对既有端点全部收紧是设计目标（回归测试钉住），不是回归
- 角色类型扩散面：shared USER_ROLES、roles.decorator/guard、SessionUser、auth.service、kb-core Viewer、assertRole、UserManageView——漏一处就是类型或行为洞
- 型号多命中多项目：下拉带项目名，创建须显式 projectId 消歧
- 修订关联刻意留在项目侧（录入员不接触代码）

## 测试策略

- api 单测：角色隔离矩阵（customizer×既有端点）、models 归一、聚合排停用、创建解析各分支、mine 过滤、编辑边界 404 同形、审计
- curl E2E 全链路（含建 customizer 账号、admin 代用）；Playwright 走查录入页；全量回归 + 冒烟

## Spec Patch

无（open 产物已含两份 delta spec，无需回写）
