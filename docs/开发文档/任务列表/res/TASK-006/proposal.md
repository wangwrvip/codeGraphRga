# Proposal: admin-user-management

## Why

平台目前没有账号管理能力：`users` 表只能靠 seed 或手工插库造人，管理员无法自主添加评审人员、重置密码或停用离职账号。评审路由、订阅通知都依赖真实用户存在，账号管理是这些配置的前置（当前正需要为评审配置创建 3 个测试账号）。

## What Changes

- 新增管理端用户管理 API（`@Roles('admin')`）：
  - `POST /admin/users`：添加用户（用户名 + 初始密码 + 邮箱地址）；
  - `PATCH /admin/users/:id`：重置密码 / 修改邮箱地址 / 停用与启用账号；
  - `GET /admin/users` 扩展：回显邮箱地址与停用状态（现有 id/username/role 三列不变，仍不暴露 password_hash）。
- 邮箱地址与通知投递单一事实源对齐：管理员设置的邮箱落到现有用户投递地址存储（`user_notify_prefs` kind=email，UPSERT 语义），用户自助入口（`PUT /me/notify-prefs/email`）回显一致。
- 登录增加停用校验：被停用账号 SHALL 无法登录，已有会话随之失效；停用不删除任何历史数据（订阅、评审记录保留）。
- web 管理端新增「用户管理」页：列表 + 搜索 + 添加 + 重置密码/改邮箱/停用启用操作。
- 数据库 migration：`users` 表增加停用字段（邮箱不改 `users` 表结构，复用 `user_notify_prefs`）。

## Capabilities

### New Capabilities

- `kb-user-admin`: 管理员账号生命周期管理——添加用户（用户名/初始密码/邮箱）、重置密码、修改邮箱、停用/启用账号，及管理端页面与权限边界（非 admin 403、重名 409、形状非法 400、不泄露凭据材料）。

### Modified Capabilities

- `kb-auth-credentials`: 「用户与两级角色」需求扩展——登录 SHALL 校验账号停用状态：停用账号登录被拒，既有会话失效；角色体系不变（仍 admin/user 两级）。

## Impact

- **apps/api**：`users` 模块（users.controller/service 扩展 CRUD）、`auth` 登录路径（停用校验）、`subscriptions` 模块的 notify-prefs 写入复用（管理员代设邮箱走同一 UPSERT）。
- **apps/web**：新增用户管理页（管理端导航入口）；`api.ts` 增加对应调用。
- **packages/db**：migration（users 停用字段）。
- **不改动**：worker 队列与通知编排、评审路由逻辑、渠道凭据加密模型；`GET /admin/users` 既有消费方（选人控件）向后兼容（新增字段不破坏）。
- **安全面**：密码只存 bcrypt（cost 12 与 seed 一致）；API 永不回显密码/哈希；审计沿用 sync_events 机制记录账号管理操作。
