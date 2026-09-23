---
comet_change: group-project-access
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-23-group-project-access
status: final
---

# Design Doc: group-project-access（按项目的用户访问白名单）

> 上游事实源：`openspec/changes/group-project-access/{proposal,design,tasks}.md` 与 delta spec `specs/kb-project-access/spec.md`。本文是对 open 阶段高层框架（D1-D5）的技术深化。2026-09-23 用户已确认本设计方案（1c 确认闸，同时确认修订后的 openspec 产物）；「产品维度」裁定为**仅项目级白名单**；强制架构选定**方案 A：守卫集中制**。

## 1. 目标与语义总纲

- 项目默认**仅 admin 可见**；user 被列入项目「可访问用户」名单才可见、可访问。admin 恒全量、管理端不受名单影响。
- 白名单制默认封闭 ⇒ 存量收紧天然成立（无行 = 不可见），零数据回填。
- 未授权访问与「项目不存在」**同形 404**（防枚举）；判定走查库不缓存（名单变更即时生效）。
- 分组 = 既有 `users.role`（user/admin），无组实体（用户修订裁定）。

## 2. 拦截面全集（2026-09-23 代码级实证枚举）

### 2.1 路径含 projectId 的用户侧控制器（挂 `ProjectAccessGuard`）

均无 `@Roles`（登录即可），路径参数名恒为 `id`（已逐控制器实证）：

| 控制器文件 | 路由 |
|---|---|
| `apps/api/src/projects/projects.read.controller.ts` | GET `/projects/:id`（列表 GET `/projects` 无 id，守卫直通，过滤在 service） |
| `apps/api/src/history/history.controller.ts` | GET `:id/commits`、`:id/commits/:rev/diff`、`:id/compare`、POST `:id/commits/:rev/review` |
| `apps/api/src/search/search.controller.ts` | GET `:id/search`、`:id/symbols/:name/callers`、`:id/symbols/:name/callees` |
| `apps/api/src/browse/browse.controller.ts` | GET `:id/tree`、`:id/file` |
| `apps/api/src/impact/impact.controller.ts` | GET `:id/commits/:rev/impact` |
| `apps/api/src/qa/qa.controller.ts`（@Controller() + `@Post('projects/:id/qa')`） | POST `projects/:id/qa`（SSE） |

### 2.2 projectId 非路径参数的面（显式断言 / service 过滤）

| 面 | 机制 |
|---|---|
| `GET /reviews`（reviews.controller.ts:39） | service 查询按可见集过滤 |
| `GET /reviews/:id` 全族（详情/comments GET+POST/diff/files/file-diff/transition/ai-review） | 载入 review 行后断言 `project_id` 可见性 → 404 |
| `/qa/sessions` 列表 | 可见集过滤 |
| `GET/DELETE /qa/sessions/:id`、`POST /qa/sessions` | 本人会话校验既有之上，加项目可见性断言 → 404 |
| `POST /subscriptions`（projectId 在 body） | 控制器入口显式断言 → 404 |
| `GET /subscriptions` | 可见集过滤（与级联删除双保险） |
| `DELETE /subscriptions/:id` | 不改（本人行语义，无泄露） |
| `GET /notifications` | **不动**——历史收件箱是用户自己的历史数据；新增泄露由 §5 级联关闭 |

### 2.3 不动面

`admin/*`（@Roles('admin') 恒全量：projects/products/users/channels/review-routes/sync/events）、`hooks`（hookToken 机器端点）、`health`（public）、worker 编排。

### 2.4 MCP 面（apps/mcp/src/tools/）

- `kb_explore.ts` / `kb_svn-history.ts`：解析 projectId 入参后调 `canAccess`（identity 来自 `verifyPat`，已含 userId+role）；未授权抛类型化错误 → 工具返回与「项目不存在」一致的错误文本。
- `kb-projects.ts`：`listProjectMetas(ds, viewer)` 过滤版，`total` 同步收窄；不写审计的既有边界维持。

## 3. 数据模型与判定核心

### 3.1 migration（packages/db）

```sql
CREATE TABLE project_user_access (
  id BIGSERIAL PRIMARY KEY,
  project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, user_id)
);
CREATE INDEX idx_project_user_access_user ON project_user_access(user_id);
```

回滚：`DROP TABLE project_user_access`。外键 CASCADE：项目/用户删除时名单行自动清理，无悬挂。

### 3.2 kb-core 判定核心（api↔mcp 共用，verifyPat 同款分工）

```ts
// packages/kb-core/src/project-access.ts
interface Viewer { id: number; role: 'admin' | 'user' }

/** admin 恒 true（短路在前，不查库）；user 查 EXISTS。 */
async function canAccess(ds, viewer, projectId): Promise<boolean>
/** admin 返回 null（哨兵 = 全量，调用方免 JOIN）；user 返回命中项目 id 数组。 */
async function visibleProjectIds(ds, viewer): Promise<number[] | null>
/** 既有函数扩展可选 viewer：user 时 JOIN 白名单。 */
listProjectMetas(ds, viewer?)
```

`SessionUser`（sessions.guard.ts:8）与 MCP `PatIdentity`（pat.ts:24）结构上已满足 `Viewer`。

## 4. REST 强制

### 4.1 ProjectAccessGuard（apps/api/src/projects/access.guard.ts）

- 控制器级 `@UseGuards(ProjectAccessGuard)`（全局 SessionsGuard 先行，`req.user` 已就位——每请求恰好一次用户查询的总账不破）。
- 逻辑：`req.user.role === 'admin'` → 放行；`req.params?.id === undefined` → 直通（列表路由）；`Number.isInteger(+id)` 否则 404；`canAccess` false → `throw new NotFoundException('项目不存在')`。
- **同形承诺**：与 `ProjectsService.get`（projects.service.ts:149）的 `404 {message:'项目不存在'}` 逐字一致；集测断言文案。
- 守卫先于 ParseIntPipe 运行——id 非整数在守卫内就地 404，同形语义不受管道异常形状影响。

### 4.2 列表过滤（service 层）

- `ProjectsService.list(viewer?)`：admin/null 免 JOIN；user 版 SQL `JOIN project_user_access pua ON pua.project_id = p.id AND pua.user_id = $1`。`/admin/projects` 调用处不传 viewer（恒全量）。
- `GET /reviews`、`GET /qa/sessions`、`GET /subscriptions` 同法：user 时按 `visibleProjectIds` 集过滤（`project_id = ANY($ids)`；可见集为空数组时直接返回空，免查）。

### 4.3 web 联动（免改的收窄 + 一处顺手修复）

- SearchView / QaView / ReviewListView 的项目下拉全吃 `GET /projects` → 列表过滤自动收窄全部入口，零改动。
- **顺手修复（既有缺陷）**：`ProjectListView.vue` user 侧分组按 `products.value`（user 不拉 `/admin/products` → 恒空分组，用户侧渲染不出任何行）。改为由 projects 行 `productSlug` 自分组。这是白名单上线后 user 主视图的前置缺陷。

## 5. 名单管理 API + 审计 + 级联

### 5.1 端点（@Controller('admin/projects') + @Roles('admin')，review-routes.controller 同款挂法）

- `GET /admin/projects/:id/access` → `{ users: [{ userId, username, addedAt }] }`（JOIN users 回显用户名，供 UI 直接展示）。项目不存在 → 404。
- `PUT /admin/projects/:id/access`，body `{ userIds: number[] }`——**全量替换**：
  - 校验：项目不存在 404；`userIds` 非数组 / 含非整数 / 含重复 → 400；任一 userId 不存在 → 404（detail 指明缺失 id）；**停用用户允许**（停用可逆，启用即恢复，名单不联动清理）；admin 用户允许（冗余行无害，判定短路在前）。
  - 事务内：读旧名单 → diff 出 added/removed → `DELETE WHERE project_id=$1` + 批量 INSERT（或精确增删）→ **级联删除 removed 用户对本项目的 `subscriptions` 行** → 审计。
  - 响应：替换后的名单（同 GET 形状）。

### 5.2 级联的理由与边界

用户被移出名单后，既有订阅仍会让 worker 渠道推送该隐藏项目的提交动态——worker 编排是本 change 非目标，API 侧最小闭合 = 移除时删订阅。已知边界：被移除用户的**评审指派**残留（无法打开/流转 → 404，滞留至既有超时升级），后续 change 可做清理；收件箱历史行不清理。

### 5.3 审计

`writeAudit(mgr, projectId, 'project-access', 'ok', { action: 'set', added: [{id, username}], removed: [{id, username}] })`——kind 联合扩展 `'project-access'`（packages/kb-core writeAudit 与 api/mcp 引用处同步）；detail 白名单只有 id/username，无敏感值（对齐 user-admin 先例 users.service.ts:77）。

## 6. Web UI（ProjectDetailView 右栏）

- 「可访问用户」卡片：`v-if="isAdmin"`，视觉与交互范式同 AI 初审设置段（`.ai-settings` 卡片 + 保存按钮）：
  - 当前名单：el-tag 列表（username + 移除图标）；
  - 添加：远程搜索 el-select（`GET /admin/users?q=`，防抖，复用 UserManageView 选人）；
  - **保存按钮触发 PUT 全量**（本地编辑副本；与 delta spec「添加用户并保存」场景逐字吻合）；
  - 编辑副本独立拉取（GET access），独立于 5s 项目轮询——沿用 aiCfg 首次初始化防覆盖策略（ProjectDetailView.vue:117-126 先例）。
- `apps/web/src/api.ts`：`getProjectAccess(id)` / `putProjectAccess(id, userIds)`。

## 7. 迁移与上线

部署顺序：migration → api → web。上线瞬间全部存量项目对 user 不可见（用户裁定「存量也收紧」的预期行为）；恢复访问唯一途径 = 逐项目显式添加名单用户。回滚 = 代码回滚即恢复全量可见（表保留无害）。`docs/kb-platform/` 新增项目访问白名单说明，含「升级须知」一节。

## 8. 测试策略

- **单测**：判定核心（admin 短路 / 命中 / 未命中 / null 哨兵 / 空可见集）；守卫（无 id 直通、非整数 id 404、未授权 404 同形文案、成员放行）；PUT 校验形状（400/404 面）。
- **集测**：拦截矩阵逐端点族 × {user 未授权 404 同形 / 名单成员放行 / admin 全量}（REST 6 控制器 + reviews + qa-sessions + subscriptions + MCP 三工具）；三处列表过滤；access GET/PUT + 非 admin 403；级联删订阅（移除后 subscriptions 行消失）；qa 会话 404。
- **E2E 验收走查**（浏览器，3 测试账号）：wushichuan 加名单→可见可进→移除→列表消失 + 直连 404；wangzhiqiang 恒不见；admin 恒全量。
- **回归**：`pnpm test:unit` 全绿（当前基线 996）+ `pnpm smoke`。main 既有 11 例集成失败为已实证测试债，不在本 change 清偿范围。

## 9. 边界条件（记档）

- 停用用户留名单：启用即恢复访问（5.1 校验放宽的理由）。
- 守卫集中制固有权衡：新增用户侧路由默认无防线 → 拦截矩阵集测 + 评审清单兜底（用户已知情选定）。
- 守卫依赖「路径参数名恒为 `id`」约定（6 控制器实证一致；新控制器若改参数名需显式断言）。
- kb_projects 不写审计边界维持（sync_events.project_id NOT NULL）。
- GET /projects/:id 回显字段沿用 ProjectViewDto 既有掩码纪律，无新增敏感面。

## 10. Spec Patch（已确认，随本文回写 delta spec）

1. 「项目可访问用户名单管理」需求补整体替换语义句 + 新增「整体替换」场景（原名单 {A,C} 提交 {A,B} → C 移除 B 新增一次性生效）。
2. 「移除用户即时失效」场景 THEN 补：该用户对该项目的订阅一并清除，不再收到后续动态推送。
3. 新增「停用用户保留名单」场景：账号重新启用后无需重新加名单即恢复访问。
