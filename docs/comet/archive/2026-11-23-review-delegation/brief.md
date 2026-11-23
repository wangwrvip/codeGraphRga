# Outcome

评审人可以把一条评审转派给「系统上可访问该项目」的其他用户，由被转派人完成评审；转派操作在评审页完成。转派后，该评审仅**转派人、当前评审人与超级管理员**可见，其他人（包括项目内其他成员）不可见。

# Scope

- 后端：新增评审转派写接口（评审页入口），校验发起人、目标用户、评审状态；更新 `reviews.assignee_ids`。
- 后端：转派评审的读面可见性收紧（列表、详情、评论、变更文件、表态、AI 相关接口、历史页评审链接等全部读面）。
- 后端：新增 `review_delegations` 表记录历任转派关系（可见性判定与追溯来源）。
- 前端：评审详情页提供「转派」入口与选人（仅可选可访问该项目的用户）。
- 通知：被转派人收到指派通知（复用既有指派通知链路）。
- 存量：未转派评审保持现有项目级可见，行为不变。

## 目录结构

### 新建

- `docs/comet/changes/review-delegation/specs/review-delegation/spec.md`（完整目标规格）
- `packages/db/src/migrations/<ts>-ReviewDelegation.ts`（`review_delegations` 表）
- `apps/api/src/reviews/review-delegation.service.ts`（转派写面 + 可见性判定）
- 相关单测/集成测试

### 修改

- `apps/api/src/reviews/reviews.controller.ts`（转派接口 + 读面可见性）
- `apps/api/src/reviews/reviews.service.ts`（列表过滤）
- `apps/api/src/reviews/review-comments.service.ts`（详情可见性）
- `apps/api/src/history/history.service.ts`（历史页评审链接过滤）
- `apps/web/src/api.ts`、`apps/web/src/views/ReviewDetailView.vue`（转派入口）

### 删除

无。

### 明确不建

- 不新增「评审发起人 / 需求人」角色。
- 不新增转派原因/备注字段。
- 不在评审页展示转派历史列表（记录保留在服务端）。

# Non-goals

- 不改变评审状态机与多票共识聚合口径（仅 `assignee_ids` 名单发生变化）。
- 不改变 AI 初审权限与 AI 只写评论的边界。
- 不做跨项目转派。
- 不改变未转派评审的项目级可见性。
- 不改变「仅被指派评审人可表态」的既有权限口径。
- 不重置评审时限（继承剩余时间）。
- 不改变超时提醒/升级的触发时间。

# Acceptance examples

- 当前评审人 A 对 `pending` 评审 r100 转派给项目成员 C（未停用、非 `customizer`、有项目权限、未在名单）→ 成功；`assignee_ids` 由 `[A]` 变 `[C]`；A 失去表决权但可见；C 出现在「待我评审」并收到指派通知。
- 项目成员 B（非评审人）对同一评审调用转派 → 403；名单不变。
- A 已对该评审表态后转派 → 409；名单不变。
- 对 `approved` / `rejected` 评审转派 → 409；名单不变。
- 目标为停用用户 → 400；名单不变。
- 目标为无项目访问权的用户 → 400；名单不变。
- 目标为自己或已在当前名单 → 400；名单不变。
- 转派后，非参与人 B 在 `/reviews` 列表（含「待我评审」）看不到该评审；`GET /reviews/:id` 返回 404；评论、变更文件、表态、AI 接口同样不可用。
- 转派后，A（转派人）、C（被转派人）与超级管理员可见；项目其他成员不可见。
- 多评审人 `[A,B]`，A 转派给 C → `[C,B]`；B 仍可见、仍可表决；聚合按 `[C,B]` 计票。
- 链式转派 A→C、C→D → `assignee_ids=[D]`；A、C、D 与超级管理员可见；B 不可见。
- 转派后超时提醒任务不变，仍按原定时间触发并提醒当前评审人。
- 未转派评审的可见性不变：项目成员仍可见、可评论。
- 被转派人 C 被移出项目白名单后，仍可见、可评审该评审。
- 评审页仅对当前评审人、非终态、未表态显示「转派」入口。
- 转派记录只写 `review_delegations`，项目 `sync_events` 时间线不出现转派事件。

# Constraints and invariants

- 转派目标必须真实存在且可访问该项目（`project_user_access` 命中或 `role='admin'`）；`customizer` 与停用用户不可作为目标。
- 转派只能在非终态评审上进行；已表态的评审人不能转派。
- 转派评审可见性 = 历任转派人 ∪ 当前全部评审人 ∪ 超级管理员；其他人列表不可见、直接访问 404（与项目不可见同形）。
- 未转派评审可见性逐字不变。
- 评审状态只能由人工表态推进；AI 无状态变更权。
- 转派后表态权随 `assignee_ids` 变化；聚合口径不变。
- 转派记录写独立表，不写项目可见的 `sync_events` 时间线。
- 转派评审的可见性以参与关系为准，不再叠加项目白名单校验。

## 仓库事实（已调查）

- 评审行：`reviews.assignee_ids`（多人数组）、`default_reviewer_ids`；状态机 `pending → reviewing → approved/rejected`，多票共识聚合按 `assignee_ids` 交集计票。
- 可见性现状：`assertReviewVisible` = admin 直放，否则 `canAccess(project)`；列表按 `visibleProjectIds` 过滤 ⇒ **项目级可见**，项目内任何成员可见该项目全部评审。
- 表态权限：`transition` 仅校验 `assignee_ids.includes(actorId)`；admin 无越权定稿权。
- 项目访问模型：`project_user_access` 白名单 + `role='admin'` 短路；`customizer` 不可加入白名单。
- 现有指派通知：worker 建评审时 `notifyAssignees`（站内信 + 渠道）。
- 现有评审页：`ReviewDetailView.vue` 展示 `assignees` 名单，无任何转派/改派入口。
- 历史页：`history.service` 按 revision 关联 `reviews` 返回评审 id（「加入评审」行内状态源）。
- 项目 `sync_events` 时间线对项目成员可见，转派审计不能写入该时间线。

# Decisions

- D1（Q1，已确认）：**仅当前评审人**（`reviews.assignee_ids` 内）可以发起转派；项目内其他成员与未被指派的项目管理员无转派入口，接口返回 403。超级管理员不因角色获得转派权，仅在可见性上例外。
- D2（Q2，已确认）：转派是**替换自己**——从 `assignee_ids` 移除转派人、加入被转派人；转派人失去表决权但保留可见性；多评审人时只替换发起人自己，不影响其他原评审人。
- D3（Q3，已确认）：多评审人评审中，其他原评审人转派后**仍可见、仍可表决**；可见性集合 = 转派人 ∪ 当前全部评审人 ∪ 超级管理员。
- D4（Q4，已确认）：不可见覆盖该评审的**全部读面**（列表、详情、评论、变更文件、表态、AI 相关接口、历史页评审链接），其他人直接访问一律 404；未转派评审行为不变。
- D5（Q5，已确认）：被转派人**可以再次转派**；历任转派人都保留可见性，可见集合 = 历任转派人 ∪ 当前全部评审人 ∪ 超级管理员。
- D6（Q6，已确认）：**已表态的评审人不能转派**（存在 `review_verdicts` 行即 409）；转派后表决权随当前 `assignee_ids` 名单变化，聚合口径不变。
- D7（Q7，已确认）：**停用用户不可作为转派目标**；选人器过滤停用用户，接口拒绝停用目标（400）。
- D8（Q8，已确认）：被转派人之后被移出项目白名单，**仍可见、可评审**；评审参与关系独立于项目白名单。
- D9（Q9，已确认）：转派**不重置**评审时限；沿用建评审时预排的提醒/升级任务，被转派人继承剩余时间。
- D10（最终确认，2026-11-23）：用户确认目标、范围、关键决定、验收标准与非目标，进入 Build。

# Open questions

无。

# Verification expectations

- 单测：转派接口权限矩阵（发起人 / 目标用户 / 状态 / 非法目标）、转派后可见性过滤、聚合口径。
- 集成测试：转派后列表、详情、评论、变更文件、表态、历史页链接的可见性与权限。
- 前端：评审页转派入口显隐与选人范围。
