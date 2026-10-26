# 任务清单

## 1. 数据层与共享

- [x] 迁移 1760000000017-CustomizationEntry：projects.models TEXT[] 可空 + customizations.created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL；down 双向可逆；注册进 data-source.ts <!-- comet-task:b3fc128c-c93b-47b3-8516-23cef23e51d5 -->
- [x] entity 列同步（project.entity / customization.entity）+ users.role 扩 'customizer'（entity 与 seed/校验处同步） <!-- comet-task:e3b88c88-b23f-415b-93fe-a32942f948ae -->
- [x] shared：角色类型若在 @kb/shared 有定义则同步（以实际代码为准） <!-- comet-task:b30142be-a80b-44a8-8bb3-2604b1eaa890 -->

## 2. API

- [x] projects：PATCH /admin/projects/:id 支持 models 字段（admin-only 归一登记；确认 INFRA_FIELDS 口径） <!-- comet-task:3a66fc9e-a4e8-4efb-9987-3d80beed64f4 -->
- [x] 顶层 /customizations 控制器 + service：GET models（聚合/排停用/同名消歧）、POST 创建（型号→项目解析、未登记 400、多命中须 projectId、停用 409、写 created_by、三元组 409）、GET mine、PUT :cid（仅自己的，他人 404 同形）；复用 customizations.service 归一/创建/编辑/审计逻辑 <!-- comet-task:9bb43ba6-0ea6-4cb5-b5fe-c50c4bcad8af -->
- [x] users：角色扩档的创建/更新校验放行 customizer（用户管理面） <!-- comet-task:7fe70989-c25a-46c4-a67d-95c3419063f6 -->
- [x] 单测：角色隔离（customizer 进既有端点 403/404）、models 归一、下拉聚合排停用、创建链路（解析/409/400/created_by）、mine 过滤、编辑边界 404 同形、审计照写 <!-- comet-task:c3a89e30-3b18-4e48-8c5b-5b2578d509e2 -->

## 3. Web

- [x] api.ts：新端点函数与类型（EntryModelOption/MyCustomizationView 等） <!-- comet-task:89b3ca25-e0b5-4012-a9d8-7bdbf59e3319 -->
- [x] /customization-entry 页面：「协作」组菜单（admin/customizer 可见）、型号下拉（项目名消歧）、必填三项、可空属性与文档关联、我的条目列表+编辑弹窗（无修订/无 CSV/无全局浏览） <!-- comet-task:fa857070-9f13-47cc-afc0-5c9388e51f60 -->
- [x] 型号配置页 /customization-models（「管理」组、admin-only）：按项目列出/编辑型号 tags，批量粘贴入口；项目详情卡不放型号段 <!-- comet-task:a6e0c2f8-065d-41a6-a7e9-dca22201962e -->
- [x] 用户管理页角色下拉加 customizer <!-- comet-task:a6f91282-492e-41a9-810b-b0a11469ee1d -->
- [x] 路由 + 菜单归一 + spec（routes/nav 断言） <!-- comet-task:62023702-a46c-4839-a127-b6d97c1d4491 -->

## 4. 文档

- [x] docs/kb-platform/customization-ledger.md 扩节（录入员面）+ 用户指南口径；deploy 变量表核对（无新增 KB_*） <!-- comet-task:da999c40-f9ce-4f86-b520-b40011596ec2 -->

## 5. 验证

- [x] pnpm build 全仓 + pnpm test:unit 全绿（含新增用例） <!-- comet-task:57a126a6-4ce7-40b5-ba87-9d8b9b9dac47 -->
- [x] 迁移 revert→migrate 双向；psql 核对列与外键 <!-- comet-task:27dc4ba1-3086-42b7-9a63-b569849193eb -->
- [x] curl E2E：建 customizer 账号 → 登录 → models 下拉 → 创建（各失败分支）→ mine → 编辑自己/他人 404 → admin 代用；customizer 打既有端点被拒 <!-- comet-task:103fcc19-cf2e-484d-a2b4-bef9d0e6c8aa -->
- [x] Playwright UI 走查：customizer 登录 → 录入页全流程 → 我的条目编辑；admin 登记型号入口 <!-- comet-task:edf694e6-fa0f-4100-8465-9c15f02e98a3 -->
- [x] pnpm smoke 回归 <!-- comet-task:01876b93-4771-4cc8-bcbc-6ce0a1b0174e -->
