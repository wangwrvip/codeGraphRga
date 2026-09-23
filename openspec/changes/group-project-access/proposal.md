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
