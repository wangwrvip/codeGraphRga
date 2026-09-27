---
comet_change: multi-reviewer-consensus
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-27-multi-reviewer-consensus
status: final
---

# 技术设计：评审人多票共识与评审人设置

对应 OpenSpec change：`openspec/changes/multi-reviewer-consensus/`（proposal / design.md D1–D8 / 两份 delta spec）。
本文是 design 阶段的深度细化：D1–D8 的落地形态、精确 schema、事务序列、边界与测试策略。用户已确认的五项语义决策：全票通过、任一驳回立即整体 rejected、admin 无越权定稿权、remind 只催未表态者、评审人自动订阅项目动态。

## 1. 现状锚点（实现前必读）

- 定稿链路：`POST /reviews/:id/transition`（`apps/api/src/reviews/reviews.controller.ts:132`）→ `ReviewsService.transition`（事务 + 条件更新 + 终态副作用 `removeTimeout`/`publishResult`）；权限 = admin ∨ 任一 assignee，任一指派人一步终审。
- 状态机纯函数：`apps/api/src/reviews/state-machine.ts`（`TRANSITION_TARGETS`/`canTransition`/`transitionPatch`，含单测）。
- 路由引擎（**不动**）：`apps/worker/src/review/routing.ts` 首条命中规则全员指派、不做并集、未命中回落 `projects.default_reviewer_ids`。
- review-routes 管理面：`apps/api/src/notifications/review-routes.controller.ts`（全类 `@Roles('admin')`）+ `ReviewRoutesService`（整体替换、pattern 同源校验、用户存在性、上限 100）。
- 超时：`apps/worker/src/review/timeout.processor.ts`——remind 发全体 assignee、escalate 发全平台 admin（每评审最多一次，审计去重）。
- 通知（**零改动**，已核实）：`NotifyProcessor.notifyUsers`（指派/结果/告警定向通知）**只对传入 userIds 生效、不查订阅表**；订阅过滤只发生在 `runBatch`（提交批次动态，`selectSubscribers`）。⇒ 自动订阅只增强「提交动态通知」，指派通知行为不变。
- 开放面先例（project-admin-delegation 方案 A）：方法级 `@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)`，名单外 404 同形；受限选人 `GET /admin/projects/:id/access/users`；web `canManage = isAdmin || !!p`。
- 安全纪律：审计 detail 白名单（无敏感材料）；products/ 数据区只读；测试夹具 mkdtemp/DB 直插。

## 2. 数据模型（D1/D5 落地）

migration 新增两张表，既有表零改动：

```sql
-- 逐人表态：一人一票，落个人结论；聚合即时计算，不加派生列
CREATE TABLE review_verdicts (
  id         SERIAL PRIMARY KEY,
  review_id  INT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  user_id    INT NOT NULL REFERENCES users(id),
  verdict    VARCHAR(16) NOT NULL CHECK (verdict IN ('approved','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_review_verdicts_review_user UNIQUE (review_id, user_id)
);
CREATE INDEX ix_review_verdicts_review ON review_verdicts(review_id);

-- 代建订阅映射：subscriptions 行本身不动；映射记「谁的项目订阅由设置面代建」
CREATE TABLE reviewer_subscription_links (
  id            SERIAL PRIMARY KEY,
  project_id    INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id       INT NOT NULL REFERENCES users(id),
  source        VARCHAR(8) NOT NULL CHECK (source IN ('list','route')),
  owns_subscription BOOLEAN NOT NULL DEFAULT true,  -- 该空 pattern 订阅行是否由设置面 INSERT
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_reviewer_sub_links_project_user UNIQUE (project_id, user_id)
);
```

- `review_verdicts.user_id` 带 FK（与 `decided_by` 无外键的「保留历史记名」不同：表态面要 join username 展示且平台无删用户端点）；评审批次删除级联删表态。
- 表态正文评论**不进本表**：沿用 transition 的 `comment` 参数写 `review_comments`（source='human' 整体评论），表态表只存结论。
- 实体：`packages/db/src/entities/review-verdict.entity.ts`、`reviewer-subscription-link.entity.ts`，导出进 `entities/index.ts`（漏导出 = api 侧 import 失败，DI 装配测兜）。

## 3. transition 聚合语义（D2 落地）

- **DTO 收敛（BREAKING）**：`TRANSITION_TARGETS = ['approved','rejected']`；`'reviewing'` 目标废止——中间态由首个表态隐式进入（`pending --首表态--> reviewing --聚合--> 终态`，状态机形状不变）。`apps/web/src/api.ts transitionReview` 的 `to` 类型同步。
- **权限收敛**：仅 `row.assigneeIds.includes(actorId)`；`actorRole` 判断与控制器 `actorRoleOf` 查询移除（先 grep 确认无其他调用点再删）。403 文案保持「仅被指派评审人可操作」——admin 与普通非指派同文案，不泄露状态与角色差异。
- **事务序列**（`ReviewsService.transition` 重写）：
  1. 事务内 `SELECT ... FOR UPDATE` 锁评审行（并发表态串行化；替代原「读后条件更新」——聚合需要跨行一致读，显式行锁更直白）。
  2. 非终态校验：终态 → 409「状态不允许该流转」（重复对已终态评审表态落此分支）。
  3. assignee 校验 → 403。
  4. `INSERT review_verdicts`；唯一约束冲突（并发双击）→ 409「已表态过，不可重复表态」。
  5. 聚合（可提纯函数 `aggregate(review, verdicts) → {status, decided}` 供单测）：
     - `verdict='rejected'` → 立即 `status='rejected'`，`decided_at/decided_by=actor`（一票否决者）。
     - `verdict='approved'`：`status='pending'` → 先置 `reviewing`（不落 decided）；当「assignee_ids 全员在表态表中且均为 approved」→ `status='approved'`，`decided_*=actor`（末票人）。聚合查询口径 `user_id = ANY(assignee_ids)`——历史遗留非 assignee 表态不可能（权限挡），但查询仍按交集算，防口径漂移。
  6. `comment` 沿用：同事务写 `review_comments` 整体评论。
  7. 事务提交后终态副作用沿用：`removeTimeout` + `publishResult`（失败告警不回滚）。
- **读面**：评审详情（`GET /reviews/:id`，comments.detail 出口）返回 `verdicts: [{userId, username, verdict, decidedAt}]`（LEFT JOIN users 取 username）；列表页不加列（YAGNI，前端详情页自算 X/Y）。
- **空名单评审**（`assignee_ids=[]`，路由明确零人且无默认名单）：无人可表态（现状同），escalate 兜底，文档记录。

## 4. 评审人设置面（D3/D4/D8 落地）

### 4.1 API

- `ReviewRoutesController`：类级 `@Roles('admin')` 保留，`list`/`replace` 两方法加 `@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)`（与 `ProjectsController.update` 完全同款）。名单外 404 同形由守卫保证；服务层校验全部不变。
- **PUT 审计（D8）**：替换成功后写 `sync_events`，`kind='review-routes'`，detail 白名单 `{action:'replace', actor:{id,username,role}, added:[{pattern,reviewerIds,priority}], removed:[{pattern,reviewerIds,priority}]}`（按行 diff，条数受 MAX_ROUTES=100 约束）；无敏感材料。
- **名单回显**：设置卡片需要读 `defaultReviewerIds`——核实 `GET /admin/projects/:id`（`ProjectsService.get`）回显字段；若未含则补（配置字段非敏感，与 watchIntervalSec 同级）。

### 4.2 自动订阅同步（D5 落地）

- 同步函数 `syncReviewerSubscriptions(projectId, reviewerIds, source)`（服务层，两处复用）：
  1. 目标集 = 名单（source='list'）或路由规则 reviewer_ids 并集（source='route'）。
  2. 新进者：`subscriptions` 无该 `(user, project, 空 pattern)` 行则 INSERT，映射表 upsert（`owns_subscription = 是否本次 INSERT`）；行已存在（用户自建）则只记映射（`owns_subscription=false`）。
  3. 移出者（映射表有、当前目标集无）：`owns_subscription=true` 才删其空 pattern 订阅行；映射行删除。**用户自建订阅永不误删**。
  4. 同一人在名单与路由都有：映射单行（UNIQUE），source 后写胜出（仅展示用，删除判定只看「是否退出并集」）。
- 触发点：①`ProjectsService.update` 当 `defaultReviewerIds` 实际变化时；②`ReviewRoutesService.replace` 替换成功后。两处均为**保存事务外** try/catch 告警——订阅同步失败不阻塞设置保存（D5 决策）。
- 指派通知不受影响（§1 已核实 notifyUsers 不查订阅）。

### 4.3 web

- **项目详情「评审人设置」卡片**（`ProjectDetailView.vue`，`canManage` 同款门控，与「可访问用户」卡片区位）：
  - 上半部「默认评审人」：名单标签展示 + `searchAccessUsers` 远程选人 + 整体保存（PATCH `defaultReviewerIds`）。
  - 下半部「路由规则（可选）」：规则列表（pattern / 评审人标签 / priority），行增删编辑 + 整体替换保存（PUT review-routes）；服务端中文校验错误直接展示。
  - 非操作者（普通用户）不渲染该卡片（与可访问用户段同款隐藏口径）。
- **评审页**（`ReviewDetailView`）：详情头新增逐人进度区——每名 assignee 一行（用户名 + 表态徽标：已通过/已驳回/未表态）+ `X/Y 已通过`；当前用户是 assignee 且评审非终态 → 「通过 / 驳回」按钮（可带评论，走 transitionReview）；终态后全区只读。`transitionReview` 的 `to` 类型收敛为 `'approved' | 'rejected'`。

## 5. worker 超时（D6 落地）

- `TimeoutProcessor.run` remind 分支：`SELECT user_id FROM review_verdicts WHERE review_id=$1` → 与 `assignee_ids` 差集为收件人；差集为空且非终态（竞态窗口）→ 静默跳过（终态检查在前已兜常态）。escalate 分支不动。
- 建评审/路由匹配/指派通知/reconcile 全部不动。

## 6. 测试策略（TDD）

- **单测**：`aggregate` 纯函数（全票/否决/部分/单人退化/空名单）；transition 服务（403 非 assignee 含 admin、409 重复与终态、reviewing 隐式进入、终态副作用调用、并发条件路径）；state-machine 收敛后的目标集；订阅同步（补订幂等、owns 两种取值、移出删代建不删自建、名单∪路由并集）；timeout 差集过滤。
- **IT**：三账号矩阵（admin/项目管理员/名单外 × review-routes GET/PUT、名单 PATCH、404 同形 diff 为空）；PUT 审计行断言（actor 三字段 + 增删摘要）；代建订阅行 + runBatch 收件人口径；`full-loop.int.spec` 适配新流转语义；worker review IT 的 transition 用例同步。
- **web**：`pnpm --filter @kb/web build` 绿；表态按钮权限与卡片门控 wiring pins。
- 全量 `pnpm test:unit` 通过；集成仅跑本 change 相关 + 与既有基线债（11 例）对账零新增。

## 7. 边界与已知取舍

- admin 无定稿权：卡死评审（评审人离职/长期不表态）仅剩 escalate 兜底 + 调整名单/路由（对新评审生效）——用户明确接受。
- 表态不可撤回：终态前不提供改票（防聚合抖动）；错票可由整体 rejected（他人否决）或 admin 调名单后新评审纠正。
- 存量兼容：单人 assignee 存量 pending 评审语义自然兼容；已终态不动；多人 pending 即时适用新聚合（按当前 assignee_ids 快照）；表态表零回填。
- transition BREAKING：web 与 API 同 change 联动；旧 `to:'reviewing'` 调用将 400（DTO 白名单）。
- 回滚：代码回滚即回单评审人语义；新表留库无害（migration:revert 可清）。

## 8. 交付物边界

- 动面：`apps/api/src/reviews/*`、`apps/api/src/notifications/review-routes.*`、`apps/api/src/projects/*`（回显补字段 + update 订阅同步）、`apps/worker/src/review/timeout.processor.ts`、`packages/db`（migration + 实体）、`apps/web`（设置卡片 + 评审页 + api.ts）、`docs/kb-platform/{review-workflow-guide,project-access-guide}.md`。
- 不动面：路由引擎、建评审/指派/reconcile、`NotifyProcessor`、comments/files/diff 端点、AI 链路、订阅用户自服务端点、`subscriptions` 表结构。
- 后续衔接（非本 change）：多数决（2/3 等）、表态撤回、评审重开。
