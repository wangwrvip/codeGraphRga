---
comet_change: admin-user-management
role: technical-design
canonical_spec: openspec
archived-with: 2026-09-23-admin-user-management
status: final
---

# Design Doc：管理员账号生命周期管理（admin-user-management）

上游事实源：`openspec/changes/admin-user-management/`（proposal / design / specs / tasks）。
本文是对 OpenSpec design.md D1–D5 的深度技术细化，冲突时以 delta spec 为准。

## 1. 背景与代码事实

- `users(id, username UNIQUE, password_hash, role)`；seed 用 bcryptjs cost 12。
- `SessionsGuard`（auth/sessions.guard.ts）只查 `req.session?.userId`，**不查库**；`RolesGuard` 遇 `@Roles` 自行 `SELECT id,username,role FROM users WHERE id=`。
- 登录：`AuthService.verify` 按用户名取行 + `bcrypt.compare`，统一 401 防枚举。
- 邮箱投递地址：`user_notify_prefs(user_id, kind, address)`，UPSERT on `(user_id, kind)`，用户自助入口 `PUT /me/notify-prefs/:kind`；worker 投递读这张表——**唯一事实源**。
- `writeAudit(ds, projectId: number, kind, status, detail)`（packages/kb-core/src/audit.ts，51 个调用方）；`sync_events.project_id` **NOT NULL + FK** ⇒ 平台级（无项目）审计现状写不进。
- migration 惯例：`packages/db/src/migrations/<epoch>-<Name>.ts` 导出类，注册进 `data-source.ts` 的 `migrations` 数组（当前最新 `1760000000007`）。
- web：App.vue 导航以 `v-if="isAdmin"` 门控（产品管理 `/products` 先例）；管理页范式参照 `ProductManageView.vue`。

## 2. 数据模型（migration `1760000000008-UserAdmin`）

```sql
ALTER TABLE users ADD COLUMN disabled boolean NOT NULL DEFAULT false;
ALTER TABLE sync_events ALTER COLUMN project_id DROP NOT NULL;   -- FK 保留
```

- 回滚：`UPDATE sync_events SET project_id=… WHERE project_id IS NULL` 人工处置后 `SET NOT NULL`；`ALTER TABLE users DROP COLUMN disabled`。
- 旧行 `disabled=false` 即现状语义，代码先于数据兼容。

## 3. 鉴权路径：每请求恰好一次用户查询

```
请求 ─▶ SessionsGuard（先注册；@Public 直放）
         SELECT id, username, role, disabled FROM users WHERE id=<session.userId>
         行缺失 → 401「登录已失效」；disabled → 401「账号已停用」；通过 → req.user = 行
     ─▶ RolesGuard（后注册；遇 @Roles）
         复用 req.user 判角色（删除自有查询）；req.user 缺失视为未登录 401
```

- 查询数核算：`@Roles` 路由 1→1（RolesGuard 查挪到 SessionsGuard）；非 `@Roles` 用户侧路由 0→1（主键查询）——「停用后既有会话立即失效」的必要成本。
- Guard 注册顺序以 `app.module.ts` 中 `APP_GUARD` 注册序为准，**SessionsGuard 必须先于 RolesGuard**；在 RolesGuard 内对 `req.user` 缺失做防御（理论不可达，防御性 401）。
- 登录：`AuthService.verify` 的 SELECT 加 `disabled`，命中 → 401「账号已停用」（spec 场景要求明示文案；内部平台接受该轻微枚举面）。`me()` 同步校验 disabled → 401。
- 前端无需新处理：既有 401 拦截自动登出跳登录页。

## 4. users 模块 API

### 4.1 `POST /admin/users`（body: username, password, email, role?）

- username：3–64 位，`^[A-Za-z0-9][A-Za-z0-9._-]*$`；唯一冲突（duplicate key）→ 409「用户名已存在」。
- password：8–72 位。**上限 72 是 bcrypt 输入上限**——超长拒绝（400）而非静默截断（bcrypt 只取前 72 字节，`12345678…×100` 与前 72 位相同的密码会撞库）。
- email：`^[^@\s]+@[^@\s]+\.[^@\s]+$` 且 ≤256（列宽）。
- role：`'admin' | 'user'`，默认 `'user'`。
- 事务体：`INSERT INTO users (username, password_hash, role, disabled=false)` + `INSERT INTO user_notify_prefs (user_id,'email',$email) ON CONFLICT (user_id,kind) DO UPDATE SET address` + `writeAudit(ds, null, 'user-admin', 'ok', {action:'create', targetUserId, username, role})`。
- 响应：`{id, username, role, email, disabled}`。

### 4.2 `PATCH /admin/users/:id`（body: password? / email? / disabled?）

- 部分更新（与 `PATCH /admin/projects/:id` 同风格）：只动提供的字段；全空 → 400「无可更新字段」。
- password → `bcrypt.hash(pwd, 12)` 更新 `password_hash`。**不踢既有会话**（已知限制：session 无版本号；停用路径承担即时失效）。
- email → 与用户自助入口**同一 UPSERT 语义**（同一 SQL 语句形状，注释互指）；「后写覆盖」：管理员设置覆盖用户自填，反之亦然（UI 提示该语义）。
- disabled → true 时目标用户 = 当前登录 admin → 400「不能停用当前登录账号」（防自锁）。允许停用其他 admin（如双管理员交接）。
- **不提供** username / role 修改：username 是 `commits.author` → `users.username` 评审结果通知的 exact-match 键，改名破坏历史映射；改角色属高危且无需求。
- 每个实际发生的变更各写一条审计（`action` ∈ `reset-password | set-email | disable | enable`；detail 白名单 `{action, targetUserId, username}`，**绝不含密码、不含邮箱明文**——邮箱在列表本就回显，但审计保持最小面）。

### 4.3 `GET /admin/users?q=`（扩展）

```sql
SELECT u.id, u.username, u.role, u.disabled, p.address AS email
  FROM users u
  LEFT JOIN user_notify_prefs p ON p.user_id = u.id AND p.kind = 'email'
 WHERE ($1 = '' OR u.username ILIKE '%' || $1 || '%')
 ORDER BY u.id LIMIT 50
```

只增字段（`email`/`disabled`），既有消费方（选评审人控件）零破坏；显式列 SELECT 纪律不变。

## 5. kb-core 审计面

- `AuditKind` 联合追加 `'user-admin'`；`writeAudit` 的 `projectId: number → number | null`。既有调用方零改动（类型放宽向后兼容）。
- NULL 行对读取方的影响：项目时间线按 `project_id` 过滤，NULL 行天然不出现（正确行为——平台级事件不属于任何项目）。若存在全局事件视图，Build 时验证 NULL 行渲染（detail 自带 username，可读）。

## 6. web（`/users` 用户管理页）

- 路由 `/users` + 导航「用户管理」（`v-if="isAdmin"`，置于「产品管理」旁）。
- `UserManageView.vue`（范式参照 ProductManageView）：
  - 列表：用户名/角色/邮箱/状态（停用打标签）/操作；顶部搜索（`q` 即时过滤）。
  - 添加：对话框表单（用户名/初始密码/邮箱/角色下拉，默认 user），前端镜像服务端校验规则。
  - 行操作：重置密码（对话框输新密码）、改邮箱（对话框，提示「将覆盖用户自填地址」）、停用/启用（`ElMessageBox.confirm` 二次确认）。
- `api.ts`：`UserAdminItem` 类型 + `createUser` / `updateUser` / 列表复用既有 `searchUsers`（返回形状扩展）。

## 7. 错误处理汇总

| 面 | 行为 |
|---|---|
| 未登录 / 会话失效 / 停用后既有会话 | 401（SessionsGuard 统一） |
| 非 admin 调管理端点 | 403（RolesGuard，复用 req.user） |
| 用户名重复 | 409 |
| 形状非法（username/password/email）/ 空更新 / 停用自身 | 400，中文可读信息 |
| 目标用户不存在 | 404 |

## 8. 测试策略

- **集测**（`apps/api/test/`，auth-matrix 风格，KB_IT=1）：
  - CRUD 全路径：创建→登录→列表可见；重置→旧密码 401 新密码 200；改邮箱→`GET /me/notify-prefs` 一致；停用→登录 401（文案含「停用」）+ 既有会话业务请求 401 + 订阅/评审行仍在；启用恢复。
  - 错误面：403（user 角色）/ 409 / 400（短密码、超 72 密码、坏邮箱、空 PATCH、停用自身）。
  - 审计：`kind='user-admin'` 行存在、`project_id IS NULL`、detail 无密码字段。
  - 回归：auth-matrix 既有角色矩阵（RolesGuard 复用 req.user 后全绿）。
- **单测**：UsersService 校验纯函数（username/email/password 规则）。
- **smoke**：`pnpm smoke` 通过（不涉新端点，回归性质）。
- **手工 E2E**：用新功能创建 3 个账号并登录验证（tasks 4.1）。

## 9. 已知限制（记档）

1. 重置密码不踢既有会话（session 无版本号）；需要时后续加 session 版本列。
2. 管理员设置邮箱与用户自填互为覆盖（后写胜出），仅 UI 提示不改模型。
3. 停用即时生效依赖每请求一次用户查询；若未来量级上来，可加短 TTL 进程内缓存（记档，不做）。
