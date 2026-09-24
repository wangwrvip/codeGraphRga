# Comet Design Handoff

- Change: project-admin-delegation
- Phase: design
- Mode: compact
- Context hash: 9f3c603676226c8a86936e7c114fbc015d6bcb958119542dd33e0d8f240cef34

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/project-admin-delegation/proposal.md

- Source: openspec/changes/project-admin-delegation/proposal.md
- Lines: 1-33
- SHA256: c269be495c03475b8460dc9195b6183c1b097e6d32ec103968083abe96cb8c2a

```md
# project-admin-delegation Proposal

## Why

group-project-access 交付了项目白名单制：名单内普通用户可访问项目只读面，但所有管理动作（同步、重建索引、项目配置、名单管理）仍是 admin 专用。实际运营中「普通用户就是项目管理员」——名单内的用户正是负责该项目的工程师，他们无法自行触发同步、调整 AI 初审设置或维护项目名单，每次都要找 admin 代操作，权限模型与实际职责错位。

## What Changes

- **项目管理员语义确立**：项目名单内的普通用户即该项目的项目管理员（不新增角色字段，判定 = admin ∨ 该项目名单命中）；admin 全部行为短路不变。
- **同步/重建索引/同步历史开放**：POST `/admin/projects/:id/sync`、`/reindex` 与只读 GET `/admin/projects/:id/events` 对名单内项目的项目管理员开放（首次导入 import 保持 admin-only）；404 同形纪律延伸到这些管理动作——名单外用户得到与不存在项目逐字一致的「项目不存在」。
- **项目级配置字段子集开放**：PATCH `/admin/projects/:id` 的 9 个项目级配置字段对项目管理员开放——watchIntervalSec、quietHours、autoReview、defaultReviewerIds、reviewTimeoutHours、reviewEscalateHours、aiReviewEnabled、aiEngine、llmSummaryEnabled；基础设施字段（name、svnUrl、credentials、hookToken）仍仅 admin，项目管理员提交这些字段将被拒绝。
- **名单管理开放**：GET/PUT `/admin/projects/:id/access` 对项目管理员开放（全量替换 + 移除级联删订阅 + 审计语义不变，审计补充记录操作者）；配套提供项目管理员可用的受限选人查询（admin 选人端点 `/admin/users?q=` 的字段收敛形态，不开放全局用户管理）。
- **web 管理面放开**：ProjectDetailView 的同步/重建按钮、AI 初审设置卡、可访问用户名单卡与 events 拉取，及 ProjectListView 行内「同步」按钮，门控从 `isAdmin` 改为「admin ∨ 名单内」判定。
- 评审引擎语义（多人评审全票通过）、review-routes 端点管理 UI：非目标，留待后续独立 change。

## Capabilities

### New Capabilities

（无——本变更是对既有能力权限面的重对齐，不引入新能力。）

### Modified Capabilities

- `kb-admin-management`：「产品与项目管理」的项目编辑面拆分——项目级配置字段子集对项目管理员开放，基础设施字段仍仅 admin；「导入触发与同步状态监控」的触发主体从管理员扩展为项目管理员（导入除外），同步状态（sync_events）对项目管理员可见。
- `kb-project-access`：「项目可访问用户名单管理」与「项目详情白名单管理界面」从 admin 专用改为项目管理员（名单内用户）对名单内项目可用，含受限选人辅助面；白名单制默认封闭、未授权统一拦截、存量收紧等其余要求不变。

## Impact

- **api**（apps/api）：sync.controller（sync/reindex/events 守卫）、projects.controller（PATCH 字段子集判定）、access.controller（GET/PUT 守卫 + 审计 actor）、users 模块（受限选人端点）；守卫实现方式（复用/扩展 ProjectAccessGuard 或新增 admin∨名单 guard）在 design 阶段定。
- **web**（apps/web）：ProjectDetailView（三卡门控 + events）、ProjectListView（同步按钮门控）、api.ts helper、选人 picker 调用。
- **specs**：kb-admin-management、kb-project-access 各出 delta spec。
- **测试**：服务端守卫单测（名单内/外 × admin 矩阵、PATCH 字段子集拒绝、404 同形）、web wiring spec 扩展。
- **不动**：MCP 面三只读工具（名单过滤已就位）、SVN 凭据加密/掩码纪律、产品/项目创建与删除、全局用户管理、评审引擎。

```

## openspec/changes/project-admin-delegation/design.md

- Source: openspec/changes/project-admin-delegation/design.md
- Lines: 1-47
- SHA256: 2b2f43f1e968eb96c3d389245b97dac76e4a6b5a236f08a8bc4c1ddf9bd8566f

```md
# project-admin-delegation Design（高层框架）

## Context

group-project-access 已交付项目白名单制：`ProjectAccessGuard` 守卫 6 个用户侧控制器、`GET /projects` 按请求者过滤、`PUT /admin/projects/:id/access` 全量替换名单（级联删订阅 + 审计）；web-project-entry-404 已放开详情入口并统一 404 空态。现状所有管理动作集中在三个 `@Controller('admin/projects')` 控制器（类级 `@Roles('admin')`）：sync（import/sync/reindex/events）、projects（list/create/get/PATCH）、access（GET/PUT）。运营语义为「普通用户就是项目管理员」，需把管理面按项目委托给名单内用户，admin 短路不变。

## Goals / Non-Goals

**Goals:**
- 名单内用户 = 项目管理员：sync/reindex 触发、events 只读、PATCH 9 个项目级配置字段、名单 GET/PUT、受限选人，对名单内项目全部可用。
- 管理动作 404 同形：名单外用户与不存在项目逐字一致（「项目不存在」），防枚举口径从只读面延伸到写面。
- web 门控统一换判定：详情页三卡 + events + 列表同步按钮从 `isAdmin` 改为「admin ∨ 名单内」。

**Non-Goals:**
- 不新增角色/权限表（判定 = admin ∨ 名单命中，不引入 project_admin 字段）。
- 基础设施字段（name/svnUrl/credentials/hookToken）、项目创建/删除、首次导入 import 仍仅 admin。
- review-routes 端点 UI、多人评审全票通过语义（已记入后续评审 change）。
- MCP 面、全局用户管理（/admin/users 全量）、凭据掩码纪律不动。

## Decisions

- **D1 判定模型 = 名单命中，零 schema 变更**：项目管理员身份不落库，判定复用 kb-core 名单事实源（canAccess 同源）。备选：新增 project_admin 表/角色字段——rejected，用户语义即「名单内=项目管理员」，双事实源必漂移。
- **D2 守卫集中制延续**：新增「admin ∨ 项目名单命中」守卫（同形 404），以**方法级**挂到三个 admin 控制器的被开放路由（类级 `@Roles('admin')` 保留兜底 admin-only 面：import/create/list 等）。备选：控制器内手写判定——rejected，六控制器只读面已证明守卫集中制的可维护性。守卫与 `@Roles` 的组合次序、projectId 解析细节在 Design Doc 细化。
- **D3 PATCH 字段分级 + 原子拒绝**：操作者非 admin 时，请求含任一基础设施字段（name/svnUrl/credentials/hookToken，集中为常量清单）→ 整体拒绝（403），不做部分落库。备选：静默忽略非法字段——rejected，与 buildCredBlob 显式拒绝旧字段名同理由：调用方会误以为存上了。钳位/合并语义对所有操作者一致。
- **D4 受限选人 = 项目作用域新端点**：`GET /projects/:id/access/users?q=`（守卫同名单面），返回收敛字段（id/username 为主）。备选：放开 `/admin/users?q=` 给 user 角色——rejected，那是全局管理面（role/disabled 等字段不应对项目管理员暴露）。
- **D5 web 判定不新增接口**：`GET /projects` 即名单过滤后事实源——详情页能加载（GET /projects/:id 过守卫）即名单命中；前端判定 = `role==='admin' || 项目可加载`。备选：新增「我是项目管理员」查询端点——rejected，已有事实源够用。
- **D6 审计补 actor**：access 审计 detail 白名单在既有 {id, username} 基础上记录操作者标识（不含敏感材料，延续审计纪律）；sync 触发链路 sync_events 记录维持现状。
- **D7 404 同形覆盖全部管理动作**：sync/reindex/events/PATCH/GET access/PUT access 对名单外 user 统一 404「项目不存在」；名单内但动作未委托（import、基础设施字段）→ 403（项目存在性对其已知）。

## Risks / Trade-offs

- [名单自管扩散：项目管理员可拉任意用户进自己项目] → 用户明示语义（名单内=项目管理员），admin 可审计可回滚（审计记 actor）；不为委托再叠审批。
- [基础设施字段清单向前兼容：未来 PATCH 新增管理字段若漏进清单即自动开放] → 常量清单集中在单处，Design Doc 规定新增字段默认进禁改清单（白名单式开放面）。
- [events detail 含服务端路径/失败细节，对项目管理员可见] → 接受：与「同步状态监控」委托语义一致，名单外不可见已由同形拦截保证。
- [web 门控换判定涉及 5 处（三卡+events+列表按钮），漏改即权限面不一致] → wiring spec 扩展 pin 全部接线点，沿用 source-text spec 先例。

## Migration Plan

无 schema 变更、无数据回填，部署即生效。回滚 = 还原代码。存量项目语义不变（名单外用户维持 404 同形，仅新增放行路径）。

## Open Questions（→ design 阶段 Design Doc 细化）

- 守卫挂载具体形态：方法级装饰器组合与 `@Roles('admin')` 类级的共存次序、projectId 提取（ParseIntPipe 前后）。
- PATCH 基础设施字段拒绝码最终定（403 vs 400——spec 已定 403 语义，Design Doc 复核 Nest 惯例与既有错误语义表）。
- 受限选人返回字段集是否含 email（admin picker 现含；项目管理员面是否收敛）。
- 审计 detail 的 actor 记法（字段名与角色标注）。
- defaultReviewerIds 开放与后续「多人评审全票通过」change 的衔接边界（本 change 只开配置写入权，不改评审引擎语义）。

```

## openspec/changes/project-admin-delegation/tasks.md

- Source: openspec/changes/project-admin-delegation/tasks.md
- Lines: 1-24
- SHA256: f3e491fef04912d60bd4e187cad21a20a09ff703da07bee1d7a7766f179874ba

```md
# project-admin-delegation Tasks

## 1. api 守卫与判定核心

- [ ] 1.1 新增「admin ∨ 项目名单命中」守卫（名单外 404「项目不存在」同形；admin 短路；projectId 参数解析）及其单元测试（名单内/名单外/admin/未登录 × 同形断言）
- [ ] 1.2 守卫与类级 @Roles('admin') 的组合挂载方式验证（方法级开放、类级兜底 admin-only 面不受影响）——以 sync 控制器 import 路由回归断言佐证

## 2. api 端点开放

- [ ] 2.1 sync.controller：sync / reindex / events 三路由挂新守卫（import 保持 admin-only）+ 单测（项目管理员触发 202、名单外 404 同形、项目管理员 import 403）
- [ ] 2.2 projects.controller PATCH 字段分级：基础设施字段常量清单（name/svnUrl/credentials/hookToken），非 admin 操作者提交即整体拒绝（403、零部分落库），9 个配置字段对项目管理员开放且钳位/合并语义不变 + 单测
- [ ] 2.3 access.controller：GET/PUT 挂新守卫；审计 detail 补操作者标识（白名单字段，不含敏感材料）+ 单测（项目管理员整体替换、移除级联删订阅、自移出、名单外 404 同形）
- [ ] 2.4 受限选人端点 GET /projects/:id/access/users?q=（守卫同名单面，返回收敛字段）+ 单测（项目管理员可用、字段收敛断言、名单外 404 同形）

## 3. web 管理面放开

- [ ] 3.1 ProjectDetailView：门控从 isAdmin 改为 isProjectAdmin 判定（role==='admin' || 项目可加载）——同步/重建按钮、AI 初审设置卡、可访问用户名单卡、events 拉取四处一致
- [ ] 3.2 ProjectListView 行内「同步」按钮门控同判定（导入保持 admin-only）；api.ts 增受限选人 helper，名单卡选人调用切换

## 4. 测试与文档

- [ ] 4.1 web wiring spec 扩展：pin 五处接线点（详情四点 + 列表同步按钮）与新判定，沿用 source-text spec 先例
- [ ] 4.2 验证：全量 `pnpm test:unit` + `pnpm --filter @kb/web build` + HTTP 级三账号走查矩阵（admin/名单内/名单外 × sync/PATCH/access/选人/404 同形）
- [ ] 4.3 docs/kb-platform/project-access-guide.md 权限口径更新（项目管理员语义、开放面清单、基础设施字段边界）

```

## openspec/changes/project-admin-delegation/specs/kb-admin-management/spec.md

- Source: openspec/changes/project-admin-delegation/specs/kb-admin-management/spec.md
- Lines: 1-49
- SHA256: d73473deec1978a9ea18240b1bb54b66c7b9d5f3d40dc6df309be19692211c30

```md
# kb-admin-management Delta

## MODIFIED Requirements

### Requirement: 产品与项目管理
系统 SHALL 提供产品（product）与项目（project）的管理能力：创建/编辑/停用产品（含名称与 kebab-case slug）、在产品下创建/编辑项目（含名称、slug、SVN 地址、可选凭据）；项目创建后 SHALL 落位到 `products/<product-slug>/<project-slug>/` 目录规范。项目编辑面 SHALL 按字段分级：基础设施字段（名称、slug、SVN 地址、凭据）仅 admin 可改；项目级配置字段（watchIntervalSec、quietHours、autoReview、defaultReviewerIds、reviewTimeoutHours、reviewEscalateHours、aiReviewEnabled、aiEngine、llmSummaryEnabled）SHALL 同时对 admin 与该项目名单内的项目管理员开放，字段级钳位与合并语义对所有操作者一致。项目创建仍仅 admin。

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

### Requirement: 导入触发与同步状态监控
系统 SHALL 允许对项目触发导入（首次 svn checkout，仅 admin）与手动同步（svn update，admin 与该项目名单内的项目管理员均可），并 SHALL 展示每个项目的同步状态（当前 revision、最近同步时间、svn/索引进度、失败原因，来自 sync_events）给 admin 与项目管理员。

#### Scenario: 页面触发导入
- **WHEN** 管理员在项目页点击"导入"
- **THEN** 系统入队 svn-sync 任务，任务完成后工作副本与项目索引建成，页面状态更新

#### Scenario: 项目管理员触发同步
- **WHEN** 名单内项目管理员触发该项目同步或重建索引
- **THEN** 系统入队任务并返回受理标识（202），后续流程与 admin 触发一致

#### Scenario: 项目管理员触发导入被拒
- **WHEN** 项目管理员（非 admin）触发首次导入
- **THEN** 请求被拒绝（403），不产生任何任务

#### Scenario: 名单外用户触发同形拦截
- **WHEN** 不在名单中的普通用户触发同步/重建索引或查询同步历史
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」）

#### Scenario: 同步失败可见
- **WHEN** 某项目 svn update 失败（网络/凭据）
- **THEN** 项目状态置为 error，失败详情写入 sync_events 并在管理端可见（admin 与项目管理员），重试按钮可用

```

## openspec/changes/project-admin-delegation/specs/kb-project-access/spec.md

- Source: openspec/changes/project-admin-delegation/specs/kb-project-access/spec.md
- Lines: 1-49
- SHA256: 73ba302c8493f01120e107ac080295f1ae19f939c2bdabce9794a1a8c1b7b1bd

```md
# kb-project-access Delta

## MODIFIED Requirements

### Requirement: 项目可访问用户名单管理
系统 SHALL 提供项目级「可访问用户」名单管理：名单为用户粒度的白名单，admin 与该项目名单内的项目管理员 SHALL 可对项目添加/移除名单用户；名单变更 SHALL 即时生效（添加后该用户立即可见并可访问该项目，移除后立即失去可见性与访问）。名单管理 SHALL 采用整体替换语义（提交完整名单全量生效，保存即生效），移除用户 SHALL 连带清除其对该项目的订阅。名单变更 SHALL 写入审计（含操作者标识）。选人辅助面：admin SHALL 可用既有用户搜索；项目管理员 SHALL 可用字段收敛的受限选人查询（仅返回选人所需字段，不含全局用户管理面），不支持则不阻塞名单管理的其它路径。错误语义：不在名单中的普通用户调用名单端点 SHALL 与项目不存在同形返回（404，不泄露存在性）；入参非法（如含不存在的用户 id）返回 400。

#### Scenario: 整体替换一次性生效
- **WHEN** admin 对原名单为 {wushichuan, wangzhiqiang} 的项目提交只含 {wushichuan, wangwenrong} 的新名单
- **THEN** wangzhiqiang 被移除、wangwenrong 被添加，一次性生效

#### Scenario: 项目管理员维护名单
- **WHEN** 项目管理员（名单内用户）对该项目提交新名单
- **THEN** 整体替换生效，语义与 admin 操作一致，审计记录操作者为该项目管理员

#### Scenario: 添加用户即时生效
- **WHEN** admin 在项目 fgv100 的名单中添加用户 wushichuan
- **THEN** wushichuan 随即可在项目列表看到 fgv100 并可进入该项目

#### Scenario: 移除用户即时失效
- **WHEN** admin 将用户 wushichuan 从项目 fgv100 名单移除
- **THEN** wushichuan 立即不再可见 fgv100，项目级接口访问被拒；其对该项目的订阅一并清除，不再收到该项目后续动态推送

#### Scenario: 项目管理员移除自己
- **WHEN** 项目管理员在新名单中不包含自己并保存
- **THEN** 其立即失去该项目可见性与访问（语义与移除他人一致），级联清除其该项目订阅

#### Scenario: 项目管理员受限选人
- **WHEN** 项目管理员在名单管理中搜索用户
- **THEN** 受限选人查询返回匹配用户的选人必需信息（id/用户名等），不暴露全局管理面字段

#### Scenario: 停用用户保留名单
- **WHEN** 名单中的用户账号被停用后重新启用
- **THEN** 无需重新添加名单，该用户即恢复对该项目的可见性与访问

#### Scenario: 名单外用户调用
- **WHEN** 不在名单中的普通用户调用名单管理端点
- **THEN** 返回与项目不存在一致的响应（404），不产生任何副作用

### Requirement: 项目详情白名单管理界面
web 管理端 SHALL 在项目详情页右侧「项目资料」区提供白名单管理段：admin 与项目管理员（该项目名单内用户）可见可操作；展示当前名单并支持添加/移除用户。admin 的选人 SHALL 复用既有用户搜索能力，项目管理员的选人 SHALL 走受限选人查询。

#### Scenario: 名单段操作闭环
- **WHEN** admin 在项目详情「项目资料」区添加用户并保存
- **THEN** 名单段即时回显新成员，该用户的项目可见性随之生效

#### Scenario: 项目管理员名单段操作
- **WHEN** 项目管理员在项目详情「项目资料」区维护名单并保存
- **THEN** 名单段即时回显新名单，权限与订阅级联即时生效

```
