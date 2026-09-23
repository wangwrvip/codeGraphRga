# Comet Design Handoff

- Change: admin-user-management
- Phase: design
- Mode: compact
- Context hash: 3507e81ca22eafc6b8d175625b05c79462c1744c485eb9f022c1bf211ebf2586

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/admin-user-management/proposal.md

- Source: openspec/changes/admin-user-management/proposal.md
- Lines: 1-34
- SHA256: b5750916ed63975746ed0f33bfbe1b503a71960631f888b234ea4a786e0e50c9

```md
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

```

## openspec/changes/admin-user-management/design.md

- Source: openspec/changes/admin-user-management/design.md
- Lines: 1-64
- SHA256: 9023393f5b254e3cf484fbfc08d7acc84b80b03118c570b75435c0490c5f37cd

```md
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

```

## openspec/changes/admin-user-management/tasks.md

- Source: openspec/changes/admin-user-management/tasks.md
- Lines: 1-27
- SHA256: dc752bbaf10740b951eed2152e9720e363b6bc6921612215ad1ab950db1499be

```md
# Tasks: admin-user-management

## 1. 数据与鉴权基础

- [ ] 1.1 migration：`users` 表加列 `disabled boolean NOT NULL DEFAULT false`（含回滚脚本），跑通 `pnpm migrate`
- [ ] 1.2 鉴权路径停用校验：登录拒绝停用账号；既有会话在账号停用后立即失效（401）——挂载点与 RolesGuard 查库合并按 Design Doc 细化
- [ ] 1.3 集成测试覆盖：停用登录被拒 / 既有会话失效 / 启用恢复（挂到既有 auth-matrix 集测风格）

## 2. API：用户生命周期

- [ ] 2.1 `POST /admin/users`：用户名唯一（409）、密码 ≥8（400）、邮箱形状与 ≤256（400）、role 可选默认 user；bcrypt cost 12；创建后可登录
- [ ] 2.2 `PATCH /admin/users/:id`：`password`（重置，旧密码失效）/ `email`（UPSERT user_notify_prefs kind=email）/ `disabled`（停用/启用）部分更新语义；拒绝停用自身（400）
- [ ] 2.3 `GET /admin/users` 扩展回显 `email`（取 notify-prefs）与 `disabled`；显式列 SELECT 纪律不变（永不回 password_hash）
- [ ] 2.4 账号管理写操作审计：动作与目标用户记档，不含密码材料（kind 命名按 Design Doc）
- [ ] 2.5 API 集成测试：添加/重置/改邮箱/停用启用全路径 + 403/409/400 错误面 + 用户侧 `GET /me/notify-prefs` 回显一致

## 3. Web 管理页

- [ ] 3.1 `api.ts` 增加用户管理调用（创建/更新/列表扩展字段）
- [ ] 3.2 「用户管理」页：列表 + 搜索 + 添加表单（用户名/初始密码/邮箱）+ 行内操作（重置密码/改邮箱/停用启用，停用需确认）
- [ ] 3.3 管理端导航入口（仅 admin 可见）与路由

## 4. 验证与收尾

- [ ] 4.1 用新功能创建 3 个账号（wushichuan/wangwenrong/wangzhiqiang，初始密码 12345678，邮箱按用户提供）并登录验证
- [ ] 4.2 `pnpm test:unit` 与相关集成测试全绿；`pnpm smoke` 通过
- [ ] 4.3 文档：`docs/kb-platform/` 补账号管理使用说明（含「管理员改邮箱后写覆盖」语义）

```

## openspec/changes/admin-user-management/specs/kb-auth-credentials/spec.md

- Source: openspec/changes/admin-user-management/specs/kb-auth-credentials/spec.md
- Lines: 1-22
- SHA256: 849cba954df852f1b6fd1c0f98774520bfe1b0b5ad8cfc8f2eb6380128a84352

```md
# Delta Spec: kb-auth-credentials

## MODIFIED Requirements

### Requirement: 用户与两级角色
系统 SHALL 支持用户名密码登录（bcrypt 存储、httpOnly session cookie），角色分为 admin 与 user 两级；管理端接口（产品/项目/用户/渠道配置）SHALL 仅对 admin 开放，用户侧接口（只读检索等）对登录用户开放。登录与鉴权路径 SHALL 校验账号停用状态：被停用的账号 SHALL 无法登录，其既有会话 SHALL 失效（业务接口返回 401）。预留 LDAP 对接接口位。

#### Scenario: 管理接口权限
- **WHEN** user 角色调用项目管理接口
- **THEN** 返回 403，不产生任何副作用

#### Scenario: 未登录访问
- **WHEN** 未携带有效 session 访问任何业务接口
- **THEN** 返回 401 并引导登录

#### Scenario: 停用账号登录被拒
- **WHEN** 被停用的账号使用正确密码登录
- **THEN** 登录被拒绝并提示账号已停用，不建立会话

#### Scenario: 停用账号既有会话失效
- **WHEN** 账号被停用时持有有效 session cookie，随后访问业务接口
- **THEN** 返回 401，session 不再被接受

```

## openspec/changes/admin-user-management/specs/kb-user-admin/spec.md

- Source: openspec/changes/admin-user-management/specs/kb-user-admin/spec.md
- Lines: 1-69
- SHA256: fd89cb3ec3a61003beea6086d7fbfb23dfc921d2ca968bfcea4a56e9a157e3a2

```md
# Delta Spec: kb-user-admin

## ADDED Requirements

### Requirement: 管理员添加用户
系统 SHALL 提供管理端用户创建接口 `POST /admin/users`（仅 admin）：入参为用户名、初始密码、邮箱地址与可选角色（默认 `user`）。密码 SHALL 以 bcrypt（cost 12）存储；用户名唯一（冲突返回 409）；用户名/密码/邮箱形状非法返回 400。创建成功后新用户 SHALL 可立即登录。任何响应 SHALL 不包含密码或其哈希。

#### Scenario: 添加成功并可登录
- **WHEN** admin 提交 `{username: "wushichuan", password: "12345678", email: "wushichuan@example.com"}`
- **THEN** 创建成功返回用户概要（id/username/role/email/disabled），该用户以初始密码登录成功

#### Scenario: 用户名冲突
- **WHEN** admin 创建已存在的用户名
- **THEN** 返回 409，不产生任何写入

#### Scenario: 非法入参
- **WHEN** 密码少于 8 位、邮箱形状非法或用户名含空白
- **THEN** 返回 400 与可读校验错误

#### Scenario: 非管理员调用
- **WHEN** user 角色调用 `POST /admin/users`
- **THEN** 返回 403，不产生任何写入

### Requirement: 管理员重置密码
系统 SHALL 提供密码重置（`PATCH /admin/users/:id` 携带 `password`，仅 admin）：重置后旧密码 SHALL 失效、新密码 SHALL 可登录。重置 SHALL 不改动该用户其他字段与历史数据。

#### Scenario: 重置生效
- **WHEN** admin 将某用户密码重置为新值
- **THEN** 该用户旧密码登录失败、新密码登录成功，其余字段（邮箱/角色/停用状态）不变

### Requirement: 管理员修改邮箱地址
系统 SHALL 提供邮箱地址修改（`PATCH /admin/users/:id` 携带 `email`，仅 admin）：修改 SHALL 写入该用户的投递地址存储（`user_notify_prefs` kind=email），用户自助查询（`GET /me/notify-prefs`）SHALL 回显一致；管理员设置与用户自填 SHALL 为同一行数据（后写覆盖）。

#### Scenario: 管理员改邮箱后用户侧一致
- **WHEN** admin 将某用户邮箱改为新地址
- **THEN** 该用户 `GET /me/notify-prefs` 返回新地址，通知投递使用新地址

### Requirement: 停用与启用账号
系统 SHALL 提供账号停用/启用（`PATCH /admin/users/:id` 携带 `disabled: true/false`，仅 admin）：被停用账号 SHALL 无法登录且既有会话立即失效（业务接口 401）；停用 SHALL 保留该用户全部历史数据（订阅、评审、通知记录不删除）；系统 SHALL 拒绝停用当前登录的管理员自身。

#### Scenario: 停用后登录被拒
- **WHEN** 某账号被停用后尝试用正确密码登录
- **THEN** 登录被拒绝并提示账号已停用

#### Scenario: 停用后既有会话失效
- **WHEN** 账号 A 已登录，admin 随后停用 A
- **THEN** A 的后续业务请求返回 401

#### Scenario: 停用不删数据
- **WHEN** 被停用用户存在订阅与评审记录
- **THEN** 这些记录完整保留；启用该账号后登录与历史数据恢复可用

#### Scenario: 拒绝自停用
- **WHEN** admin 尝试停用自己
- **THEN** 返回 400，操作被拒绝

### Requirement: 用户列表安全回显
`GET /admin/users` SHALL 在既有字段（id/username/role）基础上回显邮箱地址与停用状态，SHALL 永不返回密码哈希；响应形状 SHALL 只增不改，保证既有消费方兼容。

#### Scenario: 列表回显
- **WHEN** admin 检索用户列表
- **THEN** 每项包含 id/username/role/email/disabled，不含 password_hash

### Requirement: 用户管理页面
web 管理端 SHALL 提供「用户管理」页（仅 admin 可见入口）：支持列表与搜索、添加用户（用户名/初始密码/邮箱）、重置密码、修改邮箱、停用/启用的操作入口。

#### Scenario: 管理页操作闭环
- **WHEN** admin 在用户管理页添加用户并重置其密码
- **THEN** 列表实时反映新用户与状态变化，新用户可用重置后的密码登录

```
