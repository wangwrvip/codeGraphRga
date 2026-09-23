# Design: admin-user-management

## Context

`users` 表现有 `id / username / password_hash / role`，只读检索（`GET /admin/users?q=`，显式三列防哈希泄漏）；账号来源只有 seed（bcrypt cost 12）。登录走 httpOnly session cookie，`RolesGuard` 每次查库取角色。用户邮箱（通知投递地址）已有一张 `user_notify_prefs`（`(user_id, kind)` UPSERT，`kind='email'`），且存在用户自助入口 `PUT /me/notify-prefs/:kind`——worker 投递链路读的就是这张表。

## Goals / Non-Goals

**Goals:**
- 管理员不依赖插库即可完成账号生命周期：添加（用户名/初始密码/邮箱）、重置密码、改邮箱、停用/启用。
- 邮箱只有一个事实源：管理员设置与用户自助改同一行数据。
- 停用即时生效（含既有会话），但保留全部历史数据。

**Non-Goals:**
- 组别与项目访问控制（后续 change `group-project-access`）。
- 角色体系扩展、修改用户角色的入口。
- 强制首次登录改密、用户自助改密。
- 物理删除账号。

## Decisions

### D1 邮箱落点：复用 `user_notify_prefs`，不给 `users` 表加邮箱列
- 管理员设置邮箱 = 以管理员身份对该用户执行既有 UPSERT（同一存储过程语义），用户侧 `GET /me/notify-prefs` 立即回显一致。
- 备选「users.email 新列」被否：投递链路读 notify-prefs，两处邮箱必然分裂（哪个算投递地址？）。
- 语义：后写覆盖（管理员改 = 覆盖用户自填，用户再自改 = 覆盖管理员），简单且无歧义。

### D2 停用字段：`users.disabled boolean NOT NULL DEFAULT false`
- 语义是「可逆停用」而非软删除；不需要 `deleted_at` 的时间语义。
- 登录路径校验 disabled；鉴权路径（session 校验）同步校验，使既有会话在停用后立即失效。具体挂载点（SessionGuard 内查库 vs 独立检查）在 Design Doc 阶段细化，验收只认行为：停用后既有会话返回 401。

### D3 密码与校验口径
- bcrypt cost 12，与 seed 完全一致。
- 添加用户：`username` 唯一（冲突 409）、非空且不含空白；`password` ≥ 8 位（400）；`email` 简单形状校验 + ≤256（对齐 notify-prefs 列宽，400）。
- `role` 可选，默认 `user`；PATCH 不提供改角色（高危操作，本次明确不做）。

### D4 API 形状：PATCH 部分更新，与 `PATCH /admin/projects/:id` 同风格
- `POST /admin/users {username, password, email, role?}`
- `PATCH /admin/users/:id {password? | email? | disabled?}`——只动提供的字段。
- 护栏：**拒绝停用当前登录的 admin 自身**（防自锁）；其余自身操作（重置自己密码、改自己邮箱）允许。

### D5 响应安全形状与审计
- `GET /admin/users` 在既有 `id/username/role` 上**只增不改**：新增 `email`、`disabled` 两字段；消费方（选人控件）向后兼容。
- 永不返回 password_hash（延续显式列 SELECT 纪律）。
- 账号管理写操作记审计（沿用 sync_events/writeAudit 通道，kind 细节在 Design Doc 定；不记录密码材料，只记录动作与目标用户）。

## Risks / Trade-offs

- [重置密码不踢既有会话]（session 无版本号）→ 已知限制记档；停用路径已覆盖「立即失效」的安全诉求；踢会话留待后续需要时加 session 版本。
- [管理员设置邮箱覆盖用户自填] → 明确「后写覆盖」语义并写进文档，UI 提示该行为。
- [弱初始密码] → 服务端 8 位下限；强制首登改密属非目标，风险记档。
- [GET /admin/users 消费方] → 只增字段，不改不删既有字段。

## Migration Plan

1. migration 仅加列 `users.disabled`（NOT NULL DEFAULT false），无数据回填，可安全回滚（DROP COLUMN）。
2. 代码先于数据兼容：旧数据 disabled=false 即现状语义。
3. 部署顺序：migration → api → web；无 worker 改动，不涉及队列重启协调。

## Open Questions

（转交 Design Doc / 实现阶段）
- 停用校验挂 SessionGuard 内还是独立 guard（每请求一次查库的成本与 RolesGuard 查库合并的机会）。
- 审计 kind 命名（如 `user-admin`）与 detail 白名单字段。
- web 用户管理页的路由与导航入口命名（「用户管理」）。
