# Comet Design Handoff

- Change: group-project-access
- Phase: design
- Mode: compact
- Context hash: 1acabece99e4484c246e1e5340a93d010e06b65c196fed19557935fdaa946552

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/group-project-access/proposal.md

- Source: openspec/changes/group-project-access/proposal.md
- Lines: 1-38
- SHA256: 6ba36fe8afa26a97fa67c9358a760e9f1e8356466b4ae8434e36fcf87fb06db2

```md
# Proposal: group-project-access

> 需求修订（2026-09-23）：本 change 原为「组别 + 两级授权」方案，用户修订为**按用户管理的分组（user/admin 角色）+ 项目级用户白名单**，组别实体整体砍掉。修订原文与裁定记录见 `.comet/requirement-revision-2026-09-23.md`。change 名称沿用（批次与状态连续性），语义以本产物为准：**按项目的用户访问白名单**。

## Why

平台当前没有任何项目级访问控制：`GET /projects` 与全部项目级用户侧接口对所有登录用户开放全量项目。内部多团队共库时，需要按项目隔离可见范围——项目 owner 决定谁能看到本项目。

分组不引入新实体：直接复用用户管理的既有两级角色（`users.role`：user/admin）作为「分组」——admin 恒全量，user 按项目白名单授权。

## What Changes

- **白名单制访问模型**：项目默认**仅 admin 可见**；user 被列入某项目的「可访问用户」名单才可见、可访问该项目。名单为项目级、用户粒度。
- **名单管理**（仅 admin）：在**项目详情页右侧「项目资料」区**维护名单——展示当前名单 + 添加/移除用户（选人复用既有 `GET /admin/users?q=` 渐进搜索）；范式同「AI 初审设置」段。写操作走管理端点。
- **项目访问控制（API 层强制，非仅前端隐藏）**：
  - `GET /projects` 按请求者过滤：user 只见自己被列入名单的项目；admin 恒全量；
  - 项目级用户侧接口（历史/浏览/检索/订阅/评审/QA 及 MCP 工具）对未授权 user 统一拦截，不泄露项目存在性；
  - 移除名单成员**立即**失去可见性与访问。
- **存量收紧**：上线后所有存量项目自动变为仅 admin 可见（白名单默认封闭语义天然成立，无需数据回填），需要开放的逐项目显式添加用户。
- 数据库 migration：新增项目-用户授权表（`project_user_access` 类：project_id + user_id 白名单行）；不改 `users` 表。

## Capabilities

### New Capabilities

- `kb-project-access`: 按项目的用户访问白名单——名单管理（项目详情内维护、admin 专用）、白名单制默认封闭的可见性模型（admin 不受限）、API 层统一拦截（含 MCP 面，不泄露存在性）、上线存量收紧。

### Modified Capabilities

（无——既有 capability 规格（历史视图、检索、QA、MCP 等）描述的是功能行为本身，未承诺「所有登录用户可见所有项目」；访问控制作为平台级闸门新增，不逐条改写各 capability 规格。此决策见 design.md。）

## Impact

- **apps/api**：项目访问名单端点（`/admin/projects/:id/access` 类，形状 Design Doc 定）；`ProjectsService.list` 按请求者过滤；统一项目访问守卫挂到全部项目级用户侧控制器；MCP 工具（`kb_projects`/`kb_explore`/`kb_svn_history`）同样受限。
- **apps/web**：`ProjectDetailView` 右侧「项目资料」aside 新增白名单管理段；项目列表页数据天然随过滤变化。**不新增独立管理页**。
- **packages/db**：migration（`project_user_access` 表）。
- **行为变化（升级须知）**：上线瞬间全部存量项目对普通用户不可见——各项目 owner 需逐项目添加可访问用户后再通知使用。
- **不改动**：用户管理页（选人能力由既有 `GET /admin/users?q=` 提供）；worker 队列与同步/通知编排（按 projectId 操作，不经过用户访问面）；评审路由匹配逻辑本身。

```

## openspec/changes/group-project-access/design.md

- Source: openspec/changes/group-project-access/design.md
- Lines: 1-71
- SHA256: f6c4fe46c587f0ff76a77981406e969d099fc1f3ad58196c10f80ae1a2cc8694

```md
# Design: group-project-access

> 需求修订记录：2026-09-23 用户修订砍掉组别实体（原方案 groups 表 / users.group_id / 产品-项目两级授权 / 组管理页），改为「角色即分组 + 项目级用户白名单」。修订原文：`.comet/requirement-revision-2026-09-23.md`。本文件为修订后的高层框架；技术深化在 Design Doc 阶段完成。

## Context

项目挂在产品下（`projects.product_id → products`）；`GET /projects`（登录即可）与 `/admin/projects` 共用 `ProjectsService.list()`，全量返回、零过滤。用户侧项目级接口散布多个控制器（历史、浏览、检索、订阅、评审、QA），MCP 面经 PAT 鉴权后同样按 projectId 直查。无任何授权表。前序 change `admin-user-management` 已交付用户管理页与 `GET /admin/users?q=` 搜索（本 change 选人控件复用）；角色两级 user/admin 不变。

「分组」语义按修订直接复用 `users.role`：admin = 不受限的管理组，user = 需逐项目授权的普通组——不建组实体、不加列。

## Goals / Non-Goals

**Goals:**
- 白名单制访问模型在 **API 层一处强制**：项目默认仅 admin 可见，user 被列入名单才可见/可访问。
- 名单管理落在项目详情（owner 语境），admin 操作，复用既有选人搜索。
- 覆盖全部用户侧项目访问面（REST + MCP），未授权访问不泄露项目存在性。
- 存量项目上线即收紧（默认封闭语义天然成立）。

**Non-Goals:**
- 组别实体、多名单并集、项目内操作级权限（读写不区分，可见即可访问）。
- 产品级名单（用户指令只提项目；产品维度是否需要留 Open Questions）。
- 用户管理页改动、角色体系扩展。
- worker/同步/通知编排的任何改动。

## Decisions

### D1 「分组」= 复用 users.role，无组实体
- 2026-09-23 用户修订裁定：分组就是用户管理的两类（用户/管理员）。admin 恒全量、user 逐项目授权，无需任何新实体或 users 表改动。
- 备选「保留组实体仅简化授权」被否：用户明确砍掉组别；当前规模单项目白名单足够。

### D2 授权存储：一张 `project_user_access` 白名单表
- 行形状：`(project_id, user_id)`，唯一约束防重复；一行 = 该用户可访问该项目。
- 默认封闭：**无行即仅 admin 可见**——存量收紧、新项目基线、移除即失效，全部由同一语义覆盖，无需数据回填或状态列。
- 备选「users 加可见项目数组/黑名单制」被否：白名单制是用户裁定（默认最小可见面）；黑名单默认开放与收紧目标相反。

### D3 强制点：统一项目访问守卫 + 列表过滤
- 列表：`GET /projects` 按请求者计算可见集合过滤（user = 名单命中的项目）；`/admin/projects` 不变（admin 全量）。
- 项目级端点：一个守卫（按 projectId 参数解析 + 校验请求者可见性）统一挂到全部用户侧项目控制器与 MCP 工具的项目访问路径；**未授权与不存在同形返回 404**，不泄露存在性。
- admin 短路：守卫内 role=admin 直接放行。
- 名单变更即时生效：判定走查库，不引入缓存（记档：规模变大再加）。

### D4 既有 capability 规格不改写
- 访问控制是平台级闸门，各功能规格（历史/检索/QA/MCP）描述功能行为，未承诺全员可见；闸门语义集中在 `kb-project-access` 一处。

### D5 上线收紧（默认封闭）迁移须知
- migration 只建表，不改既有数据；代码上线瞬间全部存量项目对 user 不可见——**这是用户裁定的预期行为**（「存量也收紧」），部署顺序：migration → api/web → 各项目 admin 逐项目添加可访问用户。
- 文档写「升级须知」一节；回滚 = 代码回滚即恢复全量可见（表保留无害）。

## Risks / Trade-offs

- [端点覆盖遗漏] → 统一守卫 + 集测拦截矩阵（逐端点族枚举：历史/浏览/检索/订阅/评审/QA/MCP）。
- [上线瞬间「突然看不见」] → 用户已裁定预期行为；升级须知 + 逐项目加人的操作顺序。
- [逐项目配人 vs 组批量的效率] → 当前规模项目/用户数小，可接受；若后续项目多且团队稳定，再评估恢复组维度（记档，不在本 change）。
- [性能：每请求算可见集] → SQL JOIN 直算；当前规模不引入缓存。

## Migration Plan

1. migration：`project_user_access`（project_id/user_id 外键 + 唯一约束 + 时间戳），可回滚（DROP TABLE）。
2. 部署顺序：migration → api → web；上线后逐项目添加用户再开放使用。
3. 回滚策略：代码回滚即恢复全量可见（表保留无害）。

## Open Questions

（转交 Design Doc / 实现阶段）
- **过滤落点全集**：GET /projects、项目详情、浏览/检索、QA、MCP（`kb_projects`/`kb_explore`/`kb_svn_history`）、订阅、评审路由各自如何拦截——逐面枚举与实现挂载点。
- **名单管理 API 形态**：`PUT /admin/projects/:id/access` 整体替换（同 review-routes 先例）vs 增量 POST/DELETE。
- **响应语义**：未授权统一 404（与不存在同形，防枚举）已定方向；各面的错误形状细节 Design Doc 定。
- **产品维度**：产品本身是否也需要名单（当前仅项目级；用户指令只提项目）。
- **停用用户与名单**：停用账号能否留在名单中（倾向允许——停用者本就无法登录，启用即恢复访问，名单不必联动清理）。
- **名单变更审计**：记档 kind 与 detail 白名单（对齐 user-admin 先例）。
- **守卫对路径中 projectId 的解析方式**（Param 装饰器统一 vs 每控制器显式调用）。

```

## openspec/changes/group-project-access/tasks.md

- Source: openspec/changes/group-project-access/tasks.md
- Lines: 1-33
- SHA256: c0ef8619ba8b7e50c5d4691ed0f4a3306e7d07f6056ed68adfbcc2499d8ddfa0

```md
# Tasks: group-project-access

> 前置依赖：`admin-user-management` 已交付（选人复用 `GET /admin/users?q=`；角色两级 user/admin 即「分组」）。
> 需求修订（2026-09-23）：组别实体砍掉，本清单为修订后范围。

## 1. 数据模型

- [ ] 1.1 migration：`project_user_access`（project_id/user_id 外键 + 唯一约束 + 时间戳），含回滚脚本，`pnpm migrate` 通过
- [ ] 1.2 可见性判定查询/纯函数：项目对请求者可见 ⇔ admin 或名单命中；单测覆盖命中/未命中/admin 短路

## 2. API：名单管理

- [ ] 2.1 项目访问名单读写端点（仅 admin；形状按 Design Doc：整体替换 vs 增量）；输入校验（项目/用户存在；非法 400/404）
- [ ] 2.2 名单变更审计记档（kind 与 detail 白名单按 Design Doc，不含敏感值）
- [ ] 2.3 API 集成测试：名单读写 + 非管理员 403 错误面 + 添加/移除的可见性即时变化

## 3. 访问控制强制

- [ ] 3.1 `GET /projects` 按请求者过滤（admin 全量；user 仅名单命中项目，无名单命中则空列表）
- [ ] 3.2 统一项目访问守卫：挂到全部项目级用户侧控制器（历史/浏览/检索/订阅/评审/QA），未授权与不存在同形 404
- [ ] 3.3 MCP 面拦截：`kb_projects` 列表过滤与 `kb_explore`/`kb_svn_history` 项目访问同样受限
- [ ] 3.4 拦截矩阵集测：逐端点族枚举验证（user 未授权 404 / 名单成员放行 / admin 全量）

## 4. Web：项目详情白名单段

- [ ] 4.1 `api.ts` 增加名单读写调用
- [ ] 4.2 `ProjectDetailView` 右侧「项目资料」aside 新增白名单管理段（仅 admin 可操作；展示当前名单 + 添加/移除；选人复用用户搜索；范式同 AI 初审设置段）

## 5. 验证与收尾

- [ ] 5.1 验收走查：未配置名单仅 admin 可见；添加用户立即可见可进入；移除立即失去；user 直连未授权 id 404；admin 恒全量；MCP 受限
- [ ] 5.2 `pnpm test:unit` 与相关集成测试全绿；`pnpm smoke` 通过
- [ ] 5.3 文档：`docs/kb-platform/` 项目访问白名单说明（含「升级须知：上线即收紧，逐项目添加用户」）

```

## openspec/changes/group-project-access/specs/kb-project-access/spec.md

- Source: openspec/changes/group-project-access/specs/kb-project-access/spec.md
- Lines: 1-66
- SHA256: 36b2d2692c57cfb6e9b371334d861be8288e106938287b2aabd5cdb8afd57e76

```md
# Delta Spec: kb-project-access

## ADDED Requirements

### Requirement: 项目可访问用户名单管理
系统 SHALL 提供项目级「可访问用户」名单管理（仅 admin）：名单为用户粒度的白名单，管理员 SHALL 可对项目添加/移除名单用户；名单变更 SHALL 即时生效（添加后该用户立即可见并可访问该项目，移除后立即失去可见性与访问）。名单管理端点与项目存在性校验 SHALL 遵循既有管理端错误语义（非 admin 403、目标不存在 404、入参非法 400）。名单管理 SHALL 采用整体替换语义（提交完整名单全量生效，保存即生效）。

#### Scenario: 整体替换一次性生效
- **WHEN** admin 对原名单为 {wushichuan, wangzhiqiang} 的项目提交只含 {wushichuan, wangwenrong} 的新名单
- **THEN** wangzhiqiang 被移除、wangwenrong 被添加，一次性生效

#### Scenario: 添加用户即时生效
- **WHEN** admin 在项目 fgv100 的名单中添加用户 wushichuan
- **THEN** wushichuan 随即可在项目列表看到 fgv100 并可进入该项目

#### Scenario: 移除用户即时失效
- **WHEN** admin 将用户 wushichuan 从项目 fgv100 名单移除
- **THEN** wushichuan 立即不再可见 fgv100，项目级接口访问被拒；其对该项目的订阅一并清除，不再收到该项目后续动态推送

#### Scenario: 停用用户保留名单
- **WHEN** 名单中的用户账号被停用后重新启用
- **THEN** 无需重新添加名单，该用户即恢复对该项目的可见性与访问

#### Scenario: 非管理员调用
- **WHEN** user 角色调用名单管理端点
- **THEN** 返回 403，不产生任何副作用

### Requirement: 白名单制默认封闭的可见性
项目 SHALL 默认仅对 admin 可见：未配置名单或用户不在名单中的普通用户 SHALL 不可见该项目（`GET /projects` 列表不含它）；admin SHALL 恒可见全部项目且管理端接口不受名单影响。

#### Scenario: 未配置名单的项目对 user 不可见
- **WHEN** 项目 fgv100 未配置任何名单，普通用户查看项目列表
- **THEN** 列表不含 fgv100

#### Scenario: 名单成员列表过滤
- **WHEN** 项目 fgv100 名单含 wushichuan，其登录查看项目列表
- **THEN** 列表含 fgv100；不含其不在名单中的其他项目

#### Scenario: admin 不受限
- **WHEN** admin 查看项目列表或调用管理端项目接口
- **THEN** 返回全部项目，行为与引入白名单之前一致

### Requirement: 未授权访问统一拦截
项目级用户侧接口（含历史、浏览、检索、订阅、评审、QA）与 MCP 工具 SHALL 对未授权用户统一拦截：普通用户访问未授权项目时 SHALL 与不存在的项目同形返回（不泄露项目存在性）；admin SHALL 不受拦截。

#### Scenario: 直连未授权项目
- **WHEN** 普通用户直接请求未授权项目的任意项目级用户侧接口（如提交历史）
- **THEN** 返回与项目不存在一致的响应（404），不返回任何项目数据

#### Scenario: MCP 工具同样受限
- **WHEN** 持 PAT 的普通用户通过 MCP 工具（`kb_explore`/`kb_svn_history`）访问其未授权的项目，或经 `kb_projects` 列出项目
- **THEN** 未授权项目不可访问、不出现在列表结果中，不泄露项目内容

### Requirement: 上线存量收紧
引入白名单后，全部存量项目 SHALL 收紧为仅 admin 可见（默认封闭语义天然成立，无需数据回填）；恢复用户访问的唯一途径是逐项目显式添加名单用户。

#### Scenario: 升级后存量项目收紧
- **WHEN** 部署本变更后，存量项目尚未配置任何名单
- **THEN** 普通用户不可见任何存量项目，直至被加入对应项目名单

### Requirement: 项目详情白名单管理界面
web 管理端 SHALL 在项目详情页右侧「项目资料」区提供白名单管理段（仅 admin 可见可操作）：展示当前名单并支持添加/移除用户，选人 SHALL 复用既有用户搜索能力。

#### Scenario: 名单段操作闭环
- **WHEN** admin 在项目详情「项目资料」区添加用户并保存
- **THEN** 名单段即时回显新成员，该用户的项目可见性随之生效

```
