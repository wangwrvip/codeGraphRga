# TASK-008 project-admin-delegation Proposal

> 本页是历史归档的登记页；完整原文见 `../res/TASK-008/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-008 |
| 日期 | 2026-09-24 |
| 状态 | 已完成（已归档） |
| 模块 | api/web |
| 来源 | `openspec/changes/archive/2026-09-24-project-admin-delegation` |
| 证据 | `任务列表/res/TASK-008/` |

## 概要

group-project-access 交付了项目白名单制：名单内普通用户可访问项目只读面，但所有管理动作（同步、重建索引、项目配置、名单管理）仍是 admin 专用。实际运营中「普通用户就是项目管理员」——名单内的用户正是负责该项目的工程师，他们无法自行触发同步、调整 AI 初审设置或维护项目名单，每次都要找 admin 代操作，权限模型与实际职责错位。

## 范围

- **项目管理员语义确立**：项目名单内的普通用户即该项目的项目管理员（不新增角色字段，判定 = admin ∨ 该项目名单命中）；admin 全部行为短路不变。
- **同步/重建索引/同步历史开放**：POST `/admin/projects/:id/sync`、`/reindex` 与只读 GET `/admin/projects/:id/events` 对名单内项目的项目管理员开放（首次导入 import 保持 admin-only）；404 同形纪律延伸到这些管理动作——名单外用户得到与不存在项目逐字一致的「项目不存在」。
- **项目级配置字段子集开放**：PATCH `/admin/projects/:id` 的 9 个项目级配置字段对项目管理员开放——watchIntervalSec、quietHours、autoReview、defaultReviewerIds、reviewTimeoutHours、reviewEscalateHours、aiReviewEnabled、aiEngine、llmSummaryEnabled；基础设施字段（name、svnUrl、credentials、hookToken）仍仅 admin，项目管理员提交这些字段将被拒绝。
- **名单管理开放**：GET/PUT `/admin/projects/:id/access` 对项目管理员开放（全量替换 + 移除级联删订阅 + 审计语义不变，审计补充记录操作者）；配套提供项目管理员可用的受限选人查询（admin 选人端点 `/admin/users?q=` 的字段收敛形态，不开放全局用户管理）。
- **web 管理面放开**：ProjectDetailView 的同步/重建按钮、AI 初审设置卡、可访问用户名单卡与 events 拉取，及 ProjectListView 行内「同步」按钮，门控从 `isAdmin` 改为「admin ∨ 名单内」判定。
- 评审引擎语义（多人评审全票通过）、review-routes 端点管理 UI：非目标，留待后续独立 change。

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
