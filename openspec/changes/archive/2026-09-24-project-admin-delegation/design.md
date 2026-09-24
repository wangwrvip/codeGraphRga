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
