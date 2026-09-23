# kb-user-admin Specification

## Purpose
TBD - created by archiving change admin-user-management. Update Purpose after archive.
## Requirements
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

