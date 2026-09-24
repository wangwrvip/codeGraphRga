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
