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
