---
comet_change: project-admin-delegation
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-24-project-admin-delegation
status: final
---

# project-admin-delegation 技术设计

## 1. 背景与目标

group-project-access 交付项目白名单制（`ProjectAccessGuard` 守 6 用户侧控制器、`GET /projects` 按请求者过滤、`PUT /admin/projects/:id/access` 全量替换名单）；运营语义「普通用户=项目管理员」，需把管理面按项目委托给名单内用户：同步/重建索引/同步历史、PATCH 9 个项目级配置字段、名单管理、受限选人。基础设施字段（name/svnUrl/credentials/hookToken）、创建/删除/导入、review-routes 端点为非目标；多人评审全票通过属后续评审 change。

## 2. 核心决策：方案 A —— 复用 ProjectAccessGuard + 方法级 @Roles 覆盖（零新守卫）

### 2.1 机制依据（仓内事实）

- `roles.guard.ts:16`：RolesGuard 用 `getAllAndOverride(ROLES_KEY, [handler, class])` → **方法级 `@Roles` 元数据覆盖类级**；
- 全局守卫（`app.module.ts` APP_GUARD 顺序：SessionsGuard → RolesGuard）先于控制器/路由 `@UseGuards` 运行 → 方法级 `@Roles('admin','user')` 先把两类角色放过 RolesGuard，路由级 `ProjectAccessGuard` 再执行真正授权；
- `access.guard.ts:21` ProjectAccessGuard 语义恰为「admin 短路 ∨ 名单命中 ∨ 404『项目不存在』同形」（防御性 401、无 :id 直通、非法 id 404、canAccess 单一判定源）——与本项目开放面所需**逐条重合**。

### 2.2 挂载清单

| 控制器 | 路由 | 改动 | 结果语义 |
|---|---|---|---|
| SyncController | POST `:id/sync`、`:id/reindex`、GET `:id/events` | `@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)`（方法级） | 项目管理员可触发/读历史；名单外 404 同形 |
| SyncController | POST `:id/import` | 不动（类级 `@Roles('admin')`） | 仅 admin；user 一律 403（RolesGuard 先行，名单内外同码） |
| ProjectsController | PATCH `:id` | 同款两装饰器 + §3 字段分级 | 项目管理员可改 9 配置字段 |
| ProjectsController | GET `/admin/projects`、POST `/`、GET `:id` | 不动 | admin-only 不变 |
| AccessController | GET/PUT `:id/access` | 同款两装饰器 | 名单面开放 |
| AccessController | GET `:id/access/users`（新） | 同款两装饰器 + §4 | 受限选人 |

`ProjectAccessGuard` 仅更新文件头注释（补充方法级挂载用途说明），逻辑零改动。备选：新写 ProjectAdminGuard（第二事实源、文案必漂移——拒）、拆控制器（结构大动波及路由——拒）。

## 3. PATCH 字段分级（原子拒绝）

- `ProjectsService.update(id, dto, actor: SessionUser)` 增第三参（控制器 `@Req()` 取 `req.user` 传入，与 `UsersController.update` 同款）。
- 函数顶部：`actor.role !== 'admin'` 且 `dto` 含 `INFRA_FIELDS`（`['name','svnUrl','credentials','hookToken']`，集中常量单一来源）任一字段（`!== undefined`）→ `HttpException('需要管理员权限', 403)`，**零部分落库**（校验先于任何 SET 构造）。
- 9 个配置字段（watchIntervalSec/quietHours/autoReview/defaultReviewerIds/reviewTimeoutHours/reviewEscalateHours/aiReviewEnabled/aiEngine/llmSummaryEnabled）走既有钳位/合并逻辑，操作者无感知差异。
- 拒绝码 403 而非 404：名单内用户对项目存在性已知，无需伪装；名单外用户已被守卫 404 同形先行拦截。文案与 RolesGuard 一致。
- **向前兼容规则**：未来 PATCH 新增管理字段默认进 INFRA_FIELDS，显式委托才移出（防止新字段自动向项目管理员开放）。
- 备选（拒）：静默忽略非法字段——调用方会误以为存上（buildCredBlob 显式拒绝旧字段名同理由）；DTO 拆分双端点——破坏单 PATCH 契约、web 双倍逻辑。

## 4. 受限选人

- `AccessController` 新增 `@Get(':id/access/users') listUsers(@Param('id') id, @Query('q') q)` → `UsersService.listForPicker(q)`。
- `UsersService.listForPicker`：显式列 `SELECT u.id, u.username FROM users WHERE ($1='' OR username ILIKE '%'||$1||'%') ORDER BY id LIMIT 50`——**不含** email（PII）/role/disabled（全局管理面字段）。停用用户照常返回（名单允许停用用户、停用可逆）。
- 跨模块：UsersModule 导出 UsersService，ProjectsModule imports UsersModule。
- web 名单卡选人**全员切换**到该端点（选人只需 id/username；`/admin/users?q=` 保留给其它 admin 消费方）。

## 5. 审计 actor

`access.service.ts` replace 的审计 detail 白名单扩展为 `{action, actor: {id, username, role}, added, removed}`——`actor.role` 区分 admin 与项目管理员操作；无敏感材料（id/username/role），延续审计纪律（绝不含密码/邮箱/凭据）。actor 由控制器从 `req.user` 传入 `replace(id, dto, actor)`。sync 触发链路的 sync_events 记录维持现状（不为触发者扩审计面）。

## 6. web 门控（五处）

- `ProjectDetailView`：`const canManage = computed(() => isAdmin.value || !!p.value)`——`p` 加载成功 ⇔ GET /projects/:id 过守卫 ⇔ admin ∨ 名单内；404 态 `p=undefined` 自然无卡。四处统一换 `canManage`：同步/重建按钮、AI 初审设置卡、可访问用户名单卡、events 拉取（`if (canManage.value)`）。
- `ProjectListView`：「同步」按钮对登录用户全员渲染（用户行=名单内项目，服务端已过滤）；「导入」保持 `isAdmin`。
- `api.ts`：新增 `searchAccessUsers(projectId, q)` → GET `/admin/projects/:id/access/users?q=`；名单卡选人调用切换；既有 `searchUsers`（/admin/users）不动。

## 7. 测试策略

1. **api 单测**：`projects.service` update 字段矩阵（admin 全字段 ✓ / 项目管理员 9 字段 ✓ 回显钳位 / 项目管理员触 infra 字段 403 且零落库断言）；`users.service` listForPicker 字段收敛断言（无 email/role/disabled 键）；`access.service` replace 审计 detail 含 actor。
2. **守卫组合行为**：`test/auth-matrix.int.spec.ts` 增 delegation 矩阵——admin/名单内/名单外 × sync/PATCH/access/选人/events，404 逐字同形断言 + import 403。
3. **web wiring spec**：`project-entry-wiring.spec.ts` 同型新增 delegation 接线 pin（五处门控 + api helper + 列表按钮拆分）。
4. **verify 阶段**：全量 `pnpm test:unit` + `pnpm --filter @kb/web build` + HTTP 级三账号走查矩阵（wushichuan 名单外 / wangwenrong 名单内 / admin）。

## 8. 边界与风险

- 名单自管扩散（项目管理员可拉任意用户进自己项目）：用户明示语义；审计 actor 可追责，admin 可回滚。
- 守卫每请求一次 EXISTS 查询（无缓存）：名单即时生效的既有取舍，与用户侧控制器同账，不新增查询模式。
- events detail 含服务端路径/失败细节对项目管理员可见：与「同步状态监控」委托语义一致；名单外不可见由同形拦截保证。
- 预存在观察项（BrowseView/CommitDiffView watch 不重解析项目）不波及本面（详情页按 id 路由，无 slug 解析）。
- 回滚 = 还原代码，无 schema 变更、无数据迁移。

## 9. 与后续 change 的衔接

- `defaultReviewerIds` 开放的是**配置写入权**；评审引擎的多人指派/全票通过语义属后续评审 change（届时该字段含义随全票语义升级，一并收口）。
- review-routes 端点（PUT，整体替换）仍 admin-only 且无 UI——后续评审 change 一并处理。
