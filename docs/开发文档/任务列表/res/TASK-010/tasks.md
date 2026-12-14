# 任务清单：评审人多票共识与评审人设置

## 1. 数据模型与共识状态机

- [x] 1.1 新增逐人表态表 migration 与实体（列集、唯一约束、索引按 Design Doc），含订阅「系统代建」标记所需的最小 schema 变更；`reviews`/`review_routes` 既有列不动
- [x] 1.2 `POST /reviews/:id/transition` 改造为逐人表态聚合：个人表态落库、全票通过置 approved、任一驳回立即 rejected、首个表态隐式进入 reviewing、权限收敛为仅 assignee（admin 越权 403、非指派 403 不泄露状态、重复表态 409）、终态副作用（结果通知 + 超时任务撤销）沿用；状态机纯函数与单测同步
- [x] 1.3 评审读面带逐人表态进度：详情接口返回每名 assignee 的表态状态与 X/Y 计数；列表项口径按 Design Doc；单测覆盖

## 2. 评审人设置面（API）

- [x] 2.1 review-routes GET/PUT 开放项目管理员：方法级 `@Roles('admin','user')` + `ProjectAccessGuard` 挂载，名单外 404 同形；PUT 补审计（actor + 增删规则摘要白名单，无敏感材料）；校验口径（pattern 同源、用户存在性、条数上限）不变；单测 + IT
- [x] 2.2 评审人设置保存的自动订阅同步：默认名单（PATCH `defaultReviewerIds`）与路由（PUT review-routes）两写入口在服务层同步维护系统代建订阅（新进者幂等补订、移出者仅删代建订阅、用户自建不动）；失败不阻塞保存（告警）；单测 + IT
- [x] 2.3 三账号集成矩阵：admin/项目管理员/名单外 × 路由读写、名单保存、订阅同步生效、名单外 404 同形 diff 为空

## 3. worker 超时口径

- [x] 3.1 timeout.processor remind 分支过滤已表态者（只催未表态 assignee）；escalate 不变；单测 + IT 更新（含 full-loop 既有用例适配新流转语义）

## 4. web

- [x] 4.1 评审页逐人进度展示（每人表态状态 + X/Y 已通过）与被指派人表态交互（通过/驳回 + 可选评论）；终态后只读；wiring pins
- [x] 4.2 项目详情「评审人设置」卡片：默认评审人名单（读 PATCH 面、受限选人、整体保存）+ 可选路由规则列表（review-routes GET/PUT）；admin 与项目管理员可见可操作（`canManage` 同款判定）、非操作者只读或隐藏按 Design Doc
- [x] 4.3 `pnpm --filter @kb/web build` 绿 + 关键路径 wiring pins（表态按钮权限、卡片门控）

## 5. 文档

- [x] 5.1 更新 `docs/kb-platform/review-workflow-guide.md`（多票共识语义、评审人设置操作路径、自动订阅说明）与 `docs/kb-platform/project-access-guide.md`（速查表：review-routes 从仅 admin 移入项目管理员开放面、更新尾注）
