# Comet Design Handoff

- Change: customization-entry
- Phase: design
- Mode: compact
- Context hash: 7f4efe46434d4c1944204980b5b748325ddf51d1636489df00d81fb88daba978

Generated-by: comet-handoff.sh
Task hash policy: task-content-v1. Read tasks.md for live completion; excerpts are design-time context.

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/customization-entry/proposal.md

- Source: openspec/changes/customization-entry/proposal.md
- Lines: 1-26
- SHA256: 00a54f6c541d024c712afef06c4fbf552fea6e3dac693c4933363afdc6d43460

```md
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

```

## openspec/changes/customization-entry/design.md

- Source: openspec/changes/customization-entry/design.md
- Lines: 1-41
- SHA256: cced731fbfffa5462c8e7e93795dcdfa5dc8b97c08d43da667cd530ae54f2aea

```md
# 设计（高层框架）

> 深度技术设计由 design 阶段 Design Doc 细化；本文件记录关键架构决策。

## 决策 1：第三档角色而非白名单或轻权限

录入员"无项目权限"是硬约束。三个候选：加入项目白名单（违背约束，且会看到管理卡/凭据等敏感面）；在 ProjectAccessGuard 上开"台账写"特例（守卫语义被挖洞，权限模型出现第二条路径）；**第三档角色 customizer（采纳）**——既有 `@Roles('admin','user')` 全部端点对其自动收紧，隔离零成本成立；新端点族 `@Roles('admin','customizer')` 与项目面正交。

## 决策 2：型号登记在项目（projects.models），不从台账聚合

下拉的终点必须解析出 project_id；从既有条目聚合有鸡生蛋问题（新型号无条目则永不出现在下拉）；products 表太粗。管理员在项目详情登记设备型号（TEXT[]，归一同台账 models 规则），下拉=跨项目聚合、排除停用、同名带项目名。顺带消灭型号拼写变体（10-14 方案实测的 V200/F9164-v200 四种写法问题）。

## 决策 3：created_by 是录入员的唯一边界

他进不了任何项目台账页，所以「编辑自己创建的」只能由 `created_by = 自己` 圈定：mine 列表、PUT 编辑都按此过滤，他人/NULL 条目 404 同形。存量条目 NULL=项目侧维护，两套写面正交：全局面只碰自己的，项目面碰全部。admin 用全局面时同样只看自己创建的（全量视图走项目侧）。

## 决策 4：复用 customizations.service 的归一与创建逻辑

顶层 controller 只做「型号→项目解析 + 归属注入」，条目创建/校验/审计全部委托既有 service 方法（新增带 actor 的创建路径重载，避免复制归一代码）；编辑复用 update 的字段 diff 与文档词法校验。停用闸沿用 assertWritable 语义。

## 决策 5：修订关联留在项目侧

录入员不接触代码（只知号/型号/日期），修订关联需要提交历史知识；全局面不提供 revision 端点，避免权限面与认知面双输。

## 数据流

```
项目详情（admin）──登记──▶ projects.models
                              │
录入页（customizer）          ▼
  型号下拉 ◀── GET /customizations/models（聚合·排停用·同名消歧）
  提交 {customId, model, customDate, ...}
     │
     ▼ POST /customizations
  解析 model→project（未登记 400 / 多命中须带 projectId / 停用 409）
     │ 复用 + created_by
     ▼
  customizations（项目台账同表同约束同审计）
     │
  GET mine / PUT :cid（created_by=自己，他人 404 同形）
```

```

## openspec/changes/customization-entry/tasks.md

- Source: openspec/changes/customization-entry/tasks.md
- Lines: 1-34
- SHA256: cd6367c973f932df2a132d0a471bfad0c1d08ef15e7d7c08457cc6c8742702aa

```md
# 任务清单

## 1. 数据层与共享

- [ ] 迁移 1760000000017-CustomizationEntry：projects.models TEXT[] 可空 + customizations.created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL；down 双向可逆；注册进 data-source.ts
- [ ] entity 列同步（project.entity / customization.entity）+ users.role 扩 'customizer'（entity 与 seed/校验处同步）
- [ ] shared：角色类型若在 @kb/shared 有定义则同步（以实际代码为准）

## 2. API

- [ ] projects：PATCH /admin/projects/:id 支持 models 字段（admin-only 归一登记；确认 INFRA_FIELDS 口径）
- [ ] 顶层 /customizations 控制器 + service：GET models（聚合/排停用/同名消歧）、POST 创建（型号→项目解析、未登记 400、多命中须 projectId、停用 409、写 created_by、三元组 409）、GET mine、PUT :cid（仅自己的，他人 404 同形）；复用 customizations.service 归一/创建/编辑/审计逻辑
- [ ] users：角色扩档的创建/更新校验放行 customizer（用户管理面）
- [ ] 单测：角色隔离（customizer 进既有端点 403/404）、models 归一、下拉聚合排停用、创建链路（解析/409/400/created_by）、mine 过滤、编辑边界 404 同形、审计照写

## 3. Web

- [ ] api.ts：新端点函数与类型（EntryModelOption/MyCustomizationView 等）
- [ ] /customization-entry 页面：「协作」组菜单（admin/customizer 可见）、型号下拉（项目名消歧）、必填三项、可空属性与文档关联、我的条目列表+编辑弹窗（无修订/无 CSV/无全局浏览）
- [ ] 型号配置页 /customization-models（「管理」组、admin-only）：按项目列出/编辑型号 tags，批量粘贴入口；项目详情卡不放型号段
- [ ] 用户管理页角色下拉加 customizer
- [ ] 路由 + 菜单归一 + spec（routes/nav 断言）

## 4. 文档

- [ ] docs/kb-platform/customization-ledger.md 扩节（录入员面）+ 用户指南口径；deploy 变量表核对（无新增 KB_*）

## 5. 验证

- [ ] pnpm build 全仓 + pnpm test:unit 全绿（含新增用例）
- [ ] 迁移 revert→migrate 双向；psql 核对列与外键
- [ ] curl E2E：建 customizer 账号 → 登录 → models 下拉 → 创建（各失败分支）→ mine → 编辑自己/他人 404 → admin 代用；customizer 打既有端点被拒
- [ ] Playwright UI 走查：customizer 登录 → 录入页全流程 → 我的条目编辑；admin 登记型号入口
- [ ] pnpm smoke 回归

```

## openspec/changes/customization-entry/.openspec.yaml

- Source: openspec/changes/customization-entry/.openspec.yaml
- Lines: 1-2
- SHA256: 63c33196de2338bdf6e21f3250c142e14ca5861ffa1e6f6d57f9775f783b11ac

```md
schema: spec-driven
created: 2026-10-26

```

## openspec/changes/customization-entry/specs/customization-entry/spec.md

- Source: openspec/changes/customization-entry/specs/customization-entry/spec.md
- Lines: 1-48
- SHA256: 45c5b50a842668abaa9fdfb06eb204f60219ddb4d431414dfca36782ab5407da

```md
## ADDED Requirements

### Requirement: customizer 角色与准入隔离
平台 SHALL 支持 `users.role = 'customizer'`（第三档，与 admin/user 并列）；用户管理页 SHALL 支持创建该角色账号。customizer MUST 被一切既有 `@Roles('admin','user')` / `@Roles('admin')` 端点拒绝（403），项目访问守卫对其 404 同形——即 customizer 不获得任何项目侧或管理侧能力。新顶层 `/customizations` 端点族 MUST 挂 `@Roles('admin','customizer')`（admin 可代用，普通 user 不可用）。

#### Scenario: 角色隔离
- **WHEN** customizer 调用任何 /admin/projects、/projects/:id、评审、QA 写面等既有端点
- **THEN** 403 或 404 同形，与未授权普通用户不可区分

#### Scenario: 准入口径
- **WHEN** 普通 user 访问 /customizations 端点族
- **THEN** 403；customizer 与 admin 可用

### Requirement: 项目设备型号登记
项目 SHALL 有 `models TEXT[]` 字段（可空数组），由**平台管理员**在项目详情页维护（admin-only，同停用/凭据口径）；型号语义为项目下的设备型号（如 fgv100 ↔ [f9164-v200v2, f9164-v200, NVR120]）。型号登记 MUST 归一（trim/去空/去重/排序，同台账 models 规则）。

#### Scenario: 管理员登记
- **WHEN** admin 在项目详情提交型号清单 [" f9164-v200 ", "NVR120", "f9164-v200"]
- **THEN** 落库为 ["NVR120","f9164-v200"]（去空格/去重/排序），非 admin 请求被拒

### Requirement: 型号下拉与项目解析
GET /customizations/models MUST 返回跨项目聚合的登记型号清单，每项含型号、项目 id/名称；**停用项目的型号 MUST 排除**；同名型号出现在多个项目时 MUST 带项目名供消歧（创建时若型号命中多个项目，请求须显式带 projectId，否则 400）。POST 创建 MUST：型号未登记 → 400「型号未登记」；命中项目停用 → 409「项目已停用」；解析成功后复用既有台账创建逻辑（归一/三元组唯一校验/审计）并写 `created_by = 当前用户`；条目 models = [所选型号]。

#### Scenario: 下拉数据
- **WHEN** fgv100 登记 [f9164-v200, NVR120]、fg100 登记 [f9164-v200]、某停用项目登记 [X1]
- **THEN** models 返回 f9164-v200（两项目两条，带项目名）与 NVR120（一条），X1 不出现

#### Scenario: 创建链路
- **WHEN** customizer 选 f9164-v200（唯一命中 fgv100）提交定制号+日期
- **THEN** 条目落 fgv100 台账，models=[f9164-v200]，created_by=该用户，审计照写；三元组冲突 409

### Requirement: 我的条目与编辑边界
GET /customizations/mine MUST 仅返回 `created_by = 当前用户` 的条目（跨项目，附项目名称；admin 调用时同样只看自己创建的——admin 的全量视图走项目侧）。PUT /customizations/:cid MUST 仅允许编辑 `created_by = 当前用户` 的条目；他人/存量 NULL 条目 → 404 同形「定制条目不存在」；编辑复用全量字段与归一校验（含文档关联词法校验）；命中停用项目 409。修订关联（增删 revision）MUST NOT 出现在本端点族——那是项目侧台账的能力。

#### Scenario: 编辑边界
- **WHEN** customizer 尝试编辑另一录入员创建的条目或存量 NULL 条目
- **THEN** 404「定制条目不存在」（同形防枚举）

#### Scenario: 我的列表
- **WHEN** 录入员在 3 个项目各建有条目
- **THEN** mine 一次返回全部并逐条标注项目名；他人的条目不可见

### Requirement: 录入页面
web SHALL 提供 `/customization-entry` 页面（「协作」组菜单，仅 admin/customizer 可见）：设备型号下拉（含项目名消歧展示）+ 定制号 + 定制日期必填；类别/客户名/摘要/状态/发布记录/文档关联可空后补；下方「我的条目」列表（号/型号/日期/状态/所在项目）支持编辑（弹窗复用既有表单组件语义）。页面 MUST NOT 提供修订关联、CSV 导入、全局浏览入口。

#### Scenario: 录入走查
- **WHEN** customizer 登录 → 录入页选型号填号与日期提交
- **THEN** 创建成功提示 + 「我的条目」出现新行（带项目名）；刷新后仍在

```

## openspec/changes/customization-entry/specs/customization-ledger/spec.md

- Source: openspec/changes/customization-entry/specs/customization-ledger/spec.md
- Lines: 1-20
- SHA256: 63c70babeb3857ee64a8148898dd4034bf2d53d536715a6e941415f3a2fc447c

```md
## MODIFIED Requirements

### Requirement: 定制条目数据模型与三元组唯一性
条目 SHALL 以三元组（定制号 + 型号集合 + 定制日期）在项目内唯一；同一定制号 MUST 允许多行（型号或日期不同即独立条目）。型号集合 MUST 由服务端统一 trim/去空/去重/排序后落库与比较。定制号、型号（≥1 项）、定制日期三项 MUST 必填；号只做非空与长度（≤64 字符）宽松校验（史前定制可为目录名）。条目 SHALL 新增 `created_by`（可空引用 users；存量行 NULL=项目侧维护、仅项目侧可编辑；全局面创建时写当前用户，构成录入员的唯一可见与可编辑边界）。

#### Scenario: 归一后落库
- **WHEN** 新建条目提交型号 `[" V9 ","V8","V9"]` 与日期 `2024/3/9`
- **THEN** 落库型号为 `["V8","V9"]`、日期归一为 `2024-03-09`

#### Scenario: 撞三元组
- **WHEN** 新建或编辑后的三元组与项目内既有条目相同
- **THEN** 返回 409「相同定制号、型号、日期的条目已存在」，零写入零审计

#### Scenario: 同号多行
- **WHEN** 以同一定制号、不同型号再次创建
- **THEN** 创建成功，台账中同号各成一行

#### Scenario: 归属写入
- **WHEN** 全局面（/customizations）创建条目
- **THEN** created_by=当前用户；项目侧（/admin/projects/...）创建的条目 created_by 保持 NULL

```
