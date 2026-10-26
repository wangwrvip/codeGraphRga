---
comet_change: customization-entry
role: technical-design
canonical_spec: openspec
archived-with: 2026-10-26-customization-entry
status: final
---

# 定制录入员（customization-entry）技术设计

> 背景与裁决见 open 阶段产物；本文档为深度技术细化。

## 1. 角色扩档（零迁移）

`users.role VARCHAR(16) NOT NULL` **无 CHECK 约束**（InitFoundation 实证），扩档纯代码同步：

| 落点 | 改动 |
|---|---|
| `packages/shared/src/constants.ts` | `USER_ROLES` 加 `'customizer'`，`UserRole` 随之 |
| `apps/api/src/auth/roles.decorator.ts` / `roles.guard.ts` | 参数类型放宽为 `UserRole`（守卫逻辑不变：`required.includes(user.role)`） |
| `apps/api/src/auth/sessions.guard.ts`（SessionUser）、`auth.service.ts`、`packages/kb-core/src/project-access.ts`（Viewer） | role 类型改 `UserRole` |
| `apps/api/src/users/users.validation.ts` `assertRole` | 放行 `'customizer'`（缺省仍 'user'） |
| `apps/web/src/views/UserManageView.vue` | 角色下拉加「定制录入员」 |

既有 `@Roles('admin','user')` / `@Roles('admin')` 端点对 customizer **自动 403**（includes 不命中）；`canAccess` 对 customizer 查白名单必空 → 404 同形。隔离成立无需改动任何既有端点——但要用单测钉住（角色隔离矩阵）。

## 2. 数据层（迁移 1760000000017）

```sql
ALTER TABLE projects ADD COLUMN models TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE customizations ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
```

- `projects.models`：登记的设备型号清单；空数组=未登记（该项目型号不出现在下拉）；entity `ProjectEntity.models`
- `customizations.created_by`：nullable；ON DELETE SET NULL（删号不掉条目，条目降级为项目侧维护）；entity 同步；出口 DTO 视图需要时带出

## 3. 型号登记（专用配置页，admin-only）

**入口是全局「型号配置」页**（`/customization-models`，「管理」组菜单、admin-only）：一屏列出全部项目的已登记型号（项目名 + 型号 tags，可增删、支持粘贴批量导入文本框），逐项目提交。项目详情管理卡**不放**型号登记段（配置页是唯一入口，避免两处维护）。

- API：`UpdateProjectDto` 加可选 `models?: string[]` 并入 `INFRA_FIELDS`（非 admin 提交含 models → 403 整体拒绝，零查库——projects-delegation.spec 先例）；admin 项目列表/详情 DTO 回显 `models`。service 归一复用台账同款规则（trim/去空/去重/排序；每项 ≤64；≤50 项）
- web：`ModelConfigView`（el-table 按项目行：产品/项目名/型号 tags + 添加输入 + 批量粘贴对话框；admin 路由守卫）

## 4. 顶层 /customizations 端点族

新模块 `apps/api/src/customization-entry/`（controller + service + spec），`@Controller('customizations')` 类级 `@Roles('admin','customizer')`：

| 端点 | 行为 |
|---|---|
| GET `/customizations/models` | `SELECT id, name, slug, product_slug, models FROM projects WHERE disabled_at IS NULL AND models <> '{}'` → 展平为 `[{model, projectId, projectName}]` 按型号+项目名排序 |
| POST `/customizations` | body `{customId, model, customDate, projectId?, ...可空}`：查 `model = ANY(models)`（未登记 400「型号未登记…请联系管理员登记」；多命中且未带 projectId 400「该型号登记在多个项目，请带 projectId 消歧」；带 projectId 时校验该型号确属该项目）；`assertWritable`（停用 409——命中即停用项目，正常查询已排停用，防御性保留）；委托 customizations.service 创建（新公开方法 `createAs(projectId, payload, actor)` 写 created_by；项目侧 `create` 保持 created_by NULL） |
| GET `/customizations/mine` | `WHERE created_by = session user` 跨项目，附 `{projectId, projectName}`；含文档/修订计数等列表字段 |
| PUT `/customizations/:cid` | `requireOwnEntry`（created_by=自己，否则 404「定制条目不存在」同形）→ 委托 service.update（全字段、归一、三元组 409、审计、停用 409） |

审计复用 kind `'customization'`，detail 增加 `via: 'entry'` 标记来源面（create/update 均带），便于时间线区分录入员与项目侧操作。

## 5. web 录入页

- 路由 `/customization-entry`，菜单「协作」组；`meta.roleGate`（或守卫内判 role）仅 admin/customizer 可见可进，普通 user 404 态/隐藏菜单
- 页面结构：顶部表单卡（型号下拉 el-select filterable，option label `f9164-v200（FGV100 视频监控）`，同名型号天然消歧；定制号；日期；折叠区放可空属性+文档关联行）+「我的条目」表格（号/型号/日期/状态/项目名/操作-编辑）+ 编辑弹窗（复用/改造 CustomizationFormDialog：无修订区，提交走全局面 API）
- api.ts 新函数：`fetchEntryModels / createEntryCustomization / fetchMyCustomizations / updateEntryCustomization`；类型 `EntryModelOption { model; projectId; projectName }`、`MyCustomizationView`（复用 CustomizationView + projectName）；另 `updateProjectModels`（配置页用，复用 PATCH /admin/projects/:id）

## 6. 测试

- api：customization-entry.service.spec（fake ds 扩路由：projects.models 查询、created_by 过滤）；角色隔离矩阵放 users 或独立 spec（customizer→/admin/projects/:id/customizations 403、→/projects/:id 404、→/customizations 200；user→/customizations 403）
- web：纯函数（型号选项排序/消歧 label、角色可见性）+ routes/nav 断言
- E2E：curl 全链路 + Playwright（customizer 登录 → 下拉 → 创建 → mine → 编辑；admin 登记型号；customizer 摸项目侧被拒）
- 回归：全量单测 + build + smoke

## 7. 遗留

- 型号登记暂无批量导入（管理员手输清单足够 v1）
- 录入员改密/自助面沿用既有用户机制，不在本 change
