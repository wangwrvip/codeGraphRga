# group-project-access 需求修订记录（2026-09-23）

> 本文件是需求修订的事实记录，供恢复该 change 时重写 openspec 产物使用。
> 写入时该 change 处于 phase=design 入口等待（admin-user-management 仍在 build），selection 未切换。

## 用户修订指令（原话）

> 「group-project-access的需求我想做下修改，用户就直接按用户管理的分组就好了:用户、管理员 ,项目的权限，在项目详情中添加可访问的用户。」

> （补充，同日）「类似在 http://127.0.0.1:5173/projects/3 右侧项目资料中添加下白名单」

## UI 落点（补充指令确认）

白名单管理 UI 放 **ProjectDetailView（`apps/web/src/views/ProjectDetailView.vue`）右侧「项目资料」`<aside>`** 内（现有该区：最新提交、admin 同步/重建、AI 初审设置、同步历史折叠）。范式同「AI 初审设置」段：admin 可见可操作，展示当前名单 + 添加/移除用户（选人复用 `GET /admin/users?q=` 渐进搜索）；写操作走管理端点。

## 修订要点

1. **砍掉独立组别**：不建 groups 表、不做组管理页、users 不加 group_id——「分组」直接复用 `users.role` 的两类：user（用户）/ admin（管理员）。
2. **项目权限 = 项目详情里的「可访问的用户」名单**：在项目详情中逐项目添加/移除可访问用户。
3. （追加裁定，同日 AskUserQuestion）**白名单制**：项目默认仅 admin 可见，user 被列入名单才可见/可访问。
4. （追加裁定）**存量也收紧**：上线时所有存量项目一并变为仅 admin 可见，需逐项目显式添加用户。

## 恢复该 change 时的第一步

openspec 产物（proposal.md / design.md / tasks.md / delta specs）仍为修订前范围（组别制），**已过时**。恢复流程：

1. 按本记录 + `.comet/batches/account-group-management.json` 的 `requirement_revision` 段重写四件产物（属开放产物内容修订，重写后需用户确认——设计阶段 brainstorming 确认点即天然确认闸）。
2. 重新生成 design handoff（`comet handoff group-project-access design --write`，hash 校验会因产物变化要求重跑）。
3. 再进入 /comet-design 深度设计。

## 影响 admin-user-management 的部分

无——角色仍 admin/user 两类不变；「用户管理页」无需改动（选人能力由既有 GET /admin/users?q= 提供，group-project-access 的项目详情选人控件可直接复用）。

## 待 design 阶段澄清的开放问题（记录备忘，不在本修订内定）

- 白名单过滤的落点全集：GET /projects、项目详情、浏览/检索、QA、MCP（kb_projects/kb_explore）、订阅、评审路由各自如何拦截；项目不存在 vs 无权限的响应语义（404 归一防枚举）。
- 名单管理 API 形态：PUT /admin/projects/:id/access 整体替换（同 review-routes 先例）还是增量 POST/DELETE。
- 产品维度的意义：产品本身是否也需要名单，还是仅项目级（用户指令只提项目）。
- change 名称 group-project-access 是否仍贴切（无组别后语义是 per-project user access）——重命名成本 vs 语义漂移，恢复时裁定。
