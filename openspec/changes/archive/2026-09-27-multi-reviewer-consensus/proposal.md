# 评审人多票共识与评审人设置

## Why

评审当前的定稿语义是「任一被指派评审人一步终审」——与真实评审流程（多人各抒己见、全员通过才算过）不符；同时评审人配置（默认评审人、按目录路由）只有 API 没有 UI，且仅 admin 可操作，项目管理员无法自助管理本项目评审人。用户原话需求：「评审人可以设置多人，只有所有人审评通过，该评审才算通过」+「项目详情中添加评审人设置（多人），后续相关项目的评审通过订阅通知评审人员」。

## What Changes

- **多人全票共识状态机**（**BREAKING**：`POST /reviews/:id/transition` 语义变更）：被指派评审人逐人表态（通过/驳回），全部通过才 `approved`；任一驳回立即整体 `rejected`；admin 不再有一票定稿权（仅被指派人可表态，admin 越权 403）；已表态者重复表态 409；单人指派的评审表态即终态（1 人全票的退化情形）。
- **逐人表态落库**：新增表态记录（每评审人每笔评审一条，含结论与时间；数据模型 design 定）；评审页展示逐人进度（X/Y 已通过）与逐人表态交互。
- **评审人设置面（web UI + 权限开放）**：项目详情新增「评审人设置」——简单名单（项目默认评审人多人，UI 化既有 `defaultReviewerIds`）+ 可选按目录路由（`review_routes` 管理 UI 化既有 GET/PUT）；操作面开放为 admin ∨ 项目名单命中（与 `project-admin-delegation` 委托模型同款，名单外 404 同形）。
- **评审人自动订阅项目动态**：设置进名单/路由的评审人自动订阅该项目（与订阅者同口径收到后续提交动态通知）；名单增删时订阅同步维护（细节 design 定）。
- **超时提醒口径**：remind 只催**未表态**的评审人；escalate（升级 admin）语义不变。
- 既有不变：路由匹配引擎（首条命中规则全员指派、不做并集、回落默认名单）、AI 只写评论无状态权、终态不可流转、指派通知链路。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `code-review-workflow`：核心——「评审创建与状态机」requirement 由单评审人一步终审改为多评审人全票共识（逐人表态、全票通过、一票否决、admin 无越权定稿）；「评审人路由与超时提醒」requirement 扩展为评审人设置面（简单名单 + 可选路由、面向项目管理员开放、评审人自动订阅项目动态、remind 只催未表态者）。
- `kb-admin-management`：管理面委托延伸——评审人路由端点（GET/PUT `/admin/projects/:id/review-routes`）与默认评审人设置面从仅 admin 开放为 admin ∨ 项目名单命中；名单外用户同形 404。

## Impact

- **apps/api**：`src/reviews/*`（transition 聚合语义、逐人表态）、`src/notifications/review-routes.controller.ts`（权限开放挂 `ProjectAccessGuard`）、订阅自动维护逻辑；`src/projects/*`（默认评审人设置的读写面，可能新增/调整端点）。
- **apps/web**：项目详情「评审人设置」卡片（名单 + 路由，admin 与项目管理员可操作）；评审页逐人进度与表态交互。
- **apps/worker**：`src/review/timeout.processor.ts`（remind 过滤已表态者）。
- **packages/db**：migration 新增逐人表态表；`reviews`/`review_routes` 既有列不动。
- **packages/shared**：状态机常量/类型如需扩展（design 定）。
- **docs**：`review-workflow-guide.md`（多评审人共识语义）、`project-access-guide.md`（速查表：review-routes 从仅 admin 移入开放面）。
- **存量兼容**：单人指派的存量 pending 评审语义自然兼容；已终态评审不动；无数据回填。
- 拆分说明：路由/设置面与全票语义同属评审人域且相互衔接（多指派是全票前提），不拆分为多个 change。
