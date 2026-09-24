# Brainstorm Summary

- Change: multi-reviewer-consensus
- Date: 2026-09-24

## 确认的技术方案

（已确认——2026-09-24 用户 1c 确认）

- **表态数据模型**：新表 `review_verdicts`（review_id×user_id 唯一，verdict approved/rejected，reviews 删除级联）；`reviews` 既有列不动。备选 JSON 列被否（弱约束、难审计）。
- **transition 单端点聚合**：`to` 收敛为 approved|rejected（'reviewing' 目标废止，中间态由首个表态隐式进入）；权限收敛为仅 assignee（admin 越权 403，与普通非指派同文案不泄露）；事务 = 行锁 → 非终态校验 → assignee 校验 → INSERT verdict（唯一冲突 409）→ 聚合（rejected 立即终态 / approved 需全员）；终态副作用（removeTimeout + publishResult）沿用事务外。
- **decided_by 语义**：触发终态的表态人（一票否决者 / 末票通过者）。
- **代建订阅映射表**：新表 `reviewer_subscription_links`（project×user 唯一，source list|route，owns_subscription 标记「行是否由设置面创建」）；subscriptions 既有表零改动。移出并集者仅删 owns_subscription=true 的空 pattern 订阅行——用户自建订阅永不误删。同步点：PATCH defaultReviewerIds 变更后 + PUT review-routes 替换后（事务外 try/catch 告警，失败不阻塞保存）。
- **开放面**：review-routes GET/PUT 方法级 `@Roles('admin','user')` + `ProjectAccessGuard`（PATCH 同款），名单外 404 同形；PUT 补审计 kind='review-routes'（actor + 规则增删摘要白名单）。
- **web**：项目详情「评审人设置」卡片（名单读 PATCH 面 + 路由 GET/PUT 面，canManage 同款门控）；评审页逐人进度徽标 + X/Y + 表态按钮（终态只读）；api.ts `transitionReview` 类型同步收敛。
- **worker**：remind 分支按表态表差集只催未表态者；escalate 不变。

## 关键取舍与风险

- admin 无定稿权 ⇒ 卡死评审仅剩 escalate 兜底（用户已选择接受）。
- notifyUsers 与订阅互相独立（已核实源码）⇒ 自动订阅只增强「提交动态通知」，不改变指派通知行为，零通知语义改动。
- transition BREAKING：前端与 API 同 change 联动交付，既有调用方仅 web 一处 + 集成用例。
- 表态不可撤回（防聚合抖动）。
- 空名单评审：无人可表态（现状同），escalate 兜底，记录边界。

## 测试策略

TDD：聚合纯函数单测、transition 服务事务语义（403/409/终态/并发条件更新）、订阅同步 owns_subscription 边界、timeout 差集过滤；IT 三账号矩阵（路由读写/名单/404 同形 diff 空）+ full-loop 适配 + 代建订阅行断言；web build 绿 + wiring pins。

## Spec Patch

无（delta spec 场景已覆盖；'reviewing' 目标废止属实现细节，已含于「状态流转」场景语义）。
