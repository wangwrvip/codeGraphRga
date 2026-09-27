# Comet Design Handoff

- Change: multi-reviewer-consensus
- Phase: design
- Mode: compact
- Context hash: 9f89e5c0db998d3c2eb36509412b9b02c3adae0ca3f1cf9a8b6bc755af985add

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/multi-reviewer-consensus/proposal.md

- Source: openspec/changes/multi-reviewer-consensus/proposal.md
- Lines: 1-36
- SHA256: c605d0d332f701d0799f9d13a7737dfb6dfdfedee4a92511b3d67232517b4200

```md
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

```

## openspec/changes/multi-reviewer-consensus/design.md

- Source: openspec/changes/multi-reviewer-consensus/design.md
- Lines: 1-57
- SHA256: f7d73e5d84fdf447406cfd6a6a402af9aff4f33933695f99c21e6329a6b3a6b6

```md
# 设计：评审人多票共识与评审人设置

## Context

- 评审域现状（svn-commit-notify-review 交付）：自动建评审 → 路由指派（`routeReviewers`：首条命中规则全员指派、不做并集、未命中回落 `projects.default_reviewer_ids`，两处均已支持多人）→ 指派通知 → 超时 remind（发全体 assignee）/ escalate（升级 admin，每评审最多一次）→ 人工流转终审。
- 定稿语义现状：`POST /reviews/:id/transition`，权限 = admin ∨ 任一 assignee，**任一指派人一步终审**；`reviews.decided_by` 单人。
- 评审人配置现状：`review_routes(pattern, reviewer_ids int[], priority)` 与 `projects.default_reviewer_ids` 均已有读写端点（GET/PUT 整体替换 / PATCH），全类 `@Roles('admin')`，**无管理 UI**。
- 前置 change `project-admin-delegation` 已交付项目管理员委托模型（`ProjectAccessGuard` 方法级挂载、名单外 404 同形、PATCH 9 配置字段开放——含 `defaultReviewerIds`）。
- AI 边界不变：AI 只写评论（`review_comments.source='ai'`），无状态变更权。

## Goals / Non-Goals

**Goals:**

- 多人全票共识定稿：逐人表态、全票通过、一票否决立即生效、admin 无越权定稿权。
- 项目详情「评审人设置」：简单名单（默认评审人 UI 化）+ 可选路由规则管理，admin 与项目管理员可操作。
- 设置的评审人自动订阅项目动态（与订阅者同口径）。
- 超时 remind 只催未表态者。

**Non-Goals:**

- 评审人组实体、按权重/比例的多数决（2/3 等）。
- AI 获得表态权；终态重开（reopen）。
- 独立的默认评审人编辑 UI 之外再建新配置体系（复用既有端点语义）。
- 路由匹配引擎改动（首条命中/不并集/回落语义保持）。

## Decisions

- **D1 逐人表态数据模型**：新增表态记录表（评审 × 评审人唯一，含结论 approved/rejected、表态时间、可选评论），`reviews` 既有列不动；聚合在写路径即时计算（不加派生列）。表态不可修改（终态前不提供撤回——防聚合抖动；卡死场景由超时升级兜底）。备选：`reviews` 上加 JSON 列被否——无约束、难索引、审计弱。
- **D2 transition 端点语义**：保留 `POST /reviews/:id/transition` 单端点，`to` 语义改为「我的表态」（approved/rejected），服务端落个人表态后聚合：全票 → approved（定稿字段落库）、任一 rejected → 立即 rejected；未到全票保持 pending/reviewing。`reviewing` 中间态由首个表态隐式进入（对齐既有状态机形状）。权限收敛为**仅 assignee**（admin 兜底权废止——用户决策）。重复表态 409、非指派 403（不泄露状态口径保持）。
- **D3 开放面手法沿用方案 A**：review-routes GET/PUT 方法级 `@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)`（与 sync/PATCH/access 同款），名单外 404 同形；服务层校验（pattern 同源、用户存在性、条数上限）不变。
- **D4 评审人设置 UI 形态**：项目详情新增「评审人设置」卡片——上半部默认评审人名单（读 PATCH 面，保存走既有 PATCH `defaultReviewerIds`），下半部可选路由规则列表（走 review-routes GET/PUT）；选人复用受限选人端点（id/username）；admin 与项目管理员可见可操作（`canManage` 同款判定）。
- **D5 自动订阅**：设置进名单/路由的评审人自动创建项目订阅（幂等，空 pattern=整项目）；设置面保存时同步维护（新进者补订阅；被移出者仅删除**由设置面创建**的订阅，用户自建订阅不动——与项目访问名单级联删订阅的先例区分开）。订阅删除边界在 design 阶段细化（如何标记「系统代建」）。
- **D6 超时 remind 过滤**：timeout.processor remind 分支按表态表过滤未表态者；escalate 不变（全平台 admin、每评审最多一次）。定稿撤销超时任务链路不变。
- **D7 存量兼容**：单人 assignee 语义自然兼容（表态即终态）；已终态评审零改动；表态表无回填。存量多人 pending 评审即时适用新语义（聚合按当前 assignee_ids 快照）。
- **D8 审计**：review-routes PUT 补审计（对齐 project-access 先例，`kind='review-routes'`，detail 白名单含 actor 与增删规则摘要，无敏感材料）。默认名单走既有 PATCH 审计口径。

## Risks / Trade-offs

- [admin 无定稿权后评审可能卡死（评审人离职/长期不表态）] → 超时升级提醒 admin；运营手段为调整名单/路由（新评审生效）+ 必要时 DB 层处置（接受该取舍，用户明确选择）。
- [自动订阅与用户自建订阅的边界误删] → 仅删除可识别为系统代建的订阅（标记列或固定来源口径，design 细化）；删除失败不阻塞设置保存（告警）。
- [transition 语义 BREAKING] → 前端与 API 同 change 内联动交付；既有调用方仅 web 一处（已确认）。
- [表态与定稿竞态（末两人同时表态）] → 沿用既有条件更新（status 参与 WHERE）+ 表态表唯一约束，后者 409。

## Migration Plan

- migration 仅新增表态表（+ 订阅代建标记所需的的最小变更），不改既有表数据；部署顺序 migration → api/worker → web（compose 全栈一次完成）。
- 回滚：代码回滚即回单评审人语义（表态表留库无害）；如连表回滚单独执行 migration:revert。

## Open Questions

（→ design 阶段 Design Doc 细化）
- 表态表精确 schema（列集、索引、唯一约束命名）与「系统代建订阅」的标记方式。
- 全票落定时 `decided_by` 的语义（最后表态者 vs NULL vs 聚合语义新列）。
- 指派通知在渠道推送侧是否受订阅过滤影响（读 notify.processor 核实，自动订阅落地时对齐口径）。
- 评审页逐人进度的 API 形状（列表页是否也带聚合计数）。
- 存量多 assignee 非终态评审在新语义下的即时适用是否需要在 UI 提示。

```

## openspec/changes/multi-reviewer-consensus/tasks.md

- Source: openspec/changes/multi-reviewer-consensus/tasks.md
- Lines: 1-27
- SHA256: 3fd6d6fed910d1b635a80a776aee13966336e5443d53673f3b6d4085ec503c3d

```md
# 任务清单：评审人多票共识与评审人设置

## 1. 数据模型与共识状态机

- [ ] 1.1 新增逐人表态表 migration 与实体（列集、唯一约束、索引按 Design Doc），含订阅「系统代建」标记所需的最小 schema 变更；`reviews`/`review_routes` 既有列不动
- [ ] 1.2 `POST /reviews/:id/transition` 改造为逐人表态聚合：个人表态落库、全票通过置 approved、任一驳回立即 rejected、首个表态隐式进入 reviewing、权限收敛为仅 assignee（admin 越权 403、非指派 403 不泄露状态、重复表态 409）、终态副作用（结果通知 + 超时任务撤销）沿用；状态机纯函数与单测同步
- [ ] 1.3 评审读面带逐人表态进度：详情接口返回每名 assignee 的表态状态与 X/Y 计数；列表项口径按 Design Doc；单测覆盖

## 2. 评审人设置面（API）

- [ ] 2.1 review-routes GET/PUT 开放项目管理员：方法级 `@Roles('admin','user')` + `ProjectAccessGuard` 挂载，名单外 404 同形；PUT 补审计（actor + 增删规则摘要白名单，无敏感材料）；校验口径（pattern 同源、用户存在性、条数上限）不变；单测 + IT
- [ ] 2.2 评审人设置保存的自动订阅同步：默认名单（PATCH `defaultReviewerIds`）与路由（PUT review-routes）两写入口在服务层同步维护系统代建订阅（新进者幂等补订、移出者仅删代建订阅、用户自建不动）；失败不阻塞保存（告警）；单测 + IT
- [ ] 2.3 三账号集成矩阵：admin/项目管理员/名单外 × 路由读写、名单保存、订阅同步生效、名单外 404 同形 diff 为空

## 3. worker 超时口径

- [ ] 3.1 timeout.processor remind 分支过滤已表态者（只催未表态 assignee）；escalate 不变；单测 + IT 更新（含 full-loop 既有用例适配新流转语义）

## 4. web

- [ ] 4.1 评审页逐人进度展示（每人表态状态 + X/Y 已通过）与被指派人表态交互（通过/驳回 + 可选评论）；终态后只读；wiring pins
- [ ] 4.2 项目详情「评审人设置」卡片：默认评审人名单（读 PATCH 面、受限选人、整体保存）+ 可选路由规则列表（review-routes GET/PUT）；admin 与项目管理员可见可操作（`canManage` 同款判定）、非操作者只读或隐藏按 Design Doc
- [ ] 4.3 `pnpm --filter @kb/web build` 绿 + 关键路径 wiring pins（表态按钮权限、卡片门控）

## 5. 文档

- [ ] 5.1 更新 `docs/kb-platform/review-workflow-guide.md`（多票共识语义、评审人设置操作路径、自动订阅说明）与 `docs/kb-platform/project-access-guide.md`（速查表：review-routes 从仅 admin 移入项目管理员开放面、更新尾注）

```

## openspec/changes/multi-reviewer-consensus/specs/code-review-workflow/spec.md

- Source: openspec/changes/multi-reviewer-consensus/specs/code-review-workflow/spec.md
- Lines: 1-61
- SHA256: 8df5c6142de069386c909251e001603649ed1e7faec78e25ea3c2d61e61c50a6

```md
# code-review-workflow Delta

## MODIFIED Requirements

### Requirement: 评审创建与状态机
新提交 SHALL 按项目配置自动创建评审（状态 pending），并按评审人设置指派评审人（路由首条命中规则的评审人**全员**指派、未命中回落项目默认评审人名单，均支持多人）；评审状态机为 pending → reviewing → approved / rejected，且 SHALL 以**多票全票共识**定稿：每名被指派评审人独立表态（通过/驳回），**全部通过**才 approved，**任一驳回** SHALL 立即将评审整体置为 rejected（其余评审人无须再表态）；表态权 SHALL 仅属于被指派评审人（admin 不具有越过全票的一票定稿权）；已表态者重复表态 SHALL 被拒绝；单人指派的评审表态即终态（全票语义的退化情形）。评审完成 SHALL 通知提交人结果。

#### Scenario: 自动建评审
- **WHEN** 项目开启"自动评审"且新提交到达，命中的路由规则（或回落到的默认名单）含多名评审人
- **THEN** 创建 pending 评审并把全部评审人指派为被指派人，各自收到指派通知

#### Scenario: 状态流转
- **WHEN** 被指派评审人对评审逐人表态
- **THEN** 个人表态（通过/驳回）逐人落库并驱动聚合：未到全票保持非终态、全票通过置 approved、任一驳回立即置 rejected；定稿时提交人收到结果通知、超时提醒任务撤销

#### Scenario: 全票通过
- **WHEN** 两名被指派评审人先后均点「通过」
- **THEN** 第一人通过后评审保持非终态，第二人通过后评审置为 approved

#### Scenario: 一票否决
- **WHEN** 任一被指派评审人点「驳回」（其余评审人尚未表态）
- **THEN** 评审立即整体置为 rejected，其余评审人无须再表态，提交人收到结果通知

#### Scenario: 非指派人表态被拒
- **WHEN** 非被指派用户（含 admin）尝试对评审表态
- **THEN** 请求被拒绝（403），评审状态与既有表态不受影响

#### Scenario: 重复表态冲突
- **WHEN** 已表态的被指派评审人再次提交表态
- **THEN** 请求被拒绝（409），既有表态不变

#### Scenario: 单人指派退化
- **WHEN** 评审仅指派一名评审人且其表态
- **THEN** 表态即时决定终态（通过即 approved、驳回即 rejected），与全票语义一致

#### Scenario: 评审页逐人进度
- **WHEN** 评审处于非终态且部分评审人已表态
- **THEN** 评审页展示逐人进度（每名评审人的表态状态与 X/Y 已通过计数），被指派评审人可对自己提交表态

### Requirement: 评审人路由与超时提醒
系统 SHALL 支持项目级评审人设置：**简单名单**（项目默认评审人，多人）与可选的按目录/模块路由规则（pattern → 评审人多人，priority 越小越优先、首条命中规则全员指派且不做并集、未命中回落名单）；设置面 SHALL 对 admin 与该项目名单内的项目管理员开放（名单外用户得到与项目不存在一致的 404）。设置进名单/路由的评审人 SHALL 自动订阅该项目动态（后续提交通知与订阅者同口径）。评审超过配置时限未定稿 SHALL 仅提醒**尚未表态**的被指派评审人（可配置升级；升级 SHALL 提醒 admin 且每笔评审最多一次）；时限与提醒渠道项目级可配。

#### Scenario: 路由命中
- **WHEN** 提交仅涉及 `driver/` 目录且存在该目录的路由规则（规则评审人为多人）
- **THEN** 评审指派给该规则指定的全部评审人

#### Scenario: 超时提醒
- **WHEN** 评审 pending/reviewing 超过 24 小时（示例配置）且已有部分评审人表态
- **THEN** 仅未表态的评审人收到提醒通知，已表态者不再被催

#### Scenario: 超时升级
- **WHEN** 评审超过时限仍未定稿触发升级
- **THEN** admin 收到升级提醒（alert 级），且该评审的升级最多发生一次

#### Scenario: 项目管理员维护评审人设置
- **WHEN** 项目管理员在项目详情「评审人设置」中修改默认评审人名单或路由规则
- **THEN** 设置保存后对该项目后续新建评审生效（整体替换语义、校验口径与 admin 一致）

#### Scenario: 评审人自动订阅项目动态
- **WHEN** 评审人被设置进项目默认名单或路由规则
- **THEN** 该评审人自动订阅此项目，后续提交动态通知与订阅者同口径送达

```

## openspec/changes/multi-reviewer-consensus/specs/kb-admin-management/spec.md

- Source: openspec/changes/multi-reviewer-consensus/specs/kb-admin-management/spec.md
- Lines: 1-34
- SHA256: 262fcf6a5988e479b0b7391cb002b326314ebd0694e5c9c09dd4d034faf90617

```md
# kb-admin-management Delta

## MODIFIED Requirements

### Requirement: 产品与项目管理
系统 SHALL 提供产品（product）与项目（project）的管理能力：创建/编辑/停用产品（含名称与 kebab-case slug）、在产品下创建/编辑项目（含名称、slug、SVN 地址、可选凭据）；项目创建后 SHALL 落位到 `products/<product-slug>/<project-slug>/` 目录规范。项目编辑面 SHALL 按字段分级：基础设施字段（名称、slug、SVN 地址、凭据）仅 admin 可改；项目级配置字段（watchIntervalSec、quietHours、autoReview、defaultReviewerIds、reviewTimeoutHours、reviewEscalateHours、aiReviewEnabled、aiEngine、llmSummaryEnabled）SHALL 同时对 admin 与该项目名单内的项目管理员开放，字段级钳位与合并语义对所有操作者一致。评审人路由端点（GET/PUT `/admin/projects/:id/review-routes`）SHALL 同为 admin 与项目管理员开放（整体替换语义与校验口径不变）；名单外用户对这些管理动作 SHALL 得到与项目不存在一致的响应。项目创建仍仅 admin。

#### Scenario: 管理员创建项目
- **WHEN** 管理员填写项目名称 fgv100、选择产品 surveillance、填入 SVN 地址并提交
- **THEN** 系统创建 project 记录，工作目录路径解析为 `products/surveillance/fgv100/`

#### Scenario: slug 规范校验
- **WHEN** 提交的产品或项目 slug 不匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`
- **THEN** 请求被拒绝并返回明确校验错误

#### Scenario: 项目管理员修改配置字段
- **WHEN** 名单内项目管理员对项目 PATCH 仅含 `watchIntervalSec` 与 `aiReviewEnabled`
- **THEN** 字段按既有钳位/合并语义落库并回显生效值，与 admin 操作结果一致

#### Scenario: 项目管理员提交基础设施字段被拒
- **WHEN** 项目管理员对项目 PATCH 含 name、svnUrl、credentials 或 hookToken 任一字段
- **THEN** 请求被拒绝且不产生任何部分更新，配置字段亦不落库

#### Scenario: 名单外用户配置请求同形拦截
- **WHEN** 不在名单中的普通用户对项目 PATCH 任意字段
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」），不泄露项目存在性

#### Scenario: 项目管理员维护评审人路由
- **WHEN** 名单内项目管理员 GET/PUT 该项目的 review-routes（PUT 为整体替换）
- **THEN** 读写语义、校验口径与 admin 完全一致（200 返回规则列表）

#### Scenario: 名单外用户评审人设置同形拦截
- **WHEN** 不在名单中的普通用户调用项目的 review-routes 端点
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」），不产生任何副作用

```
