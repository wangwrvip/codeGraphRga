# Tasks: admin-user-management

## 1. 数据与鉴权基础

- [x] 1.1 migration：`users` 表加列 `disabled boolean NOT NULL DEFAULT false`（含回滚脚本），跑通 `pnpm migrate`
- [x] 1.2 鉴权路径停用校验：登录拒绝停用账号；既有会话在账号停用后立即失效（401）——挂载点与 RolesGuard 查库合并按 Design Doc 细化
- [x] 1.3 集成测试覆盖：停用登录被拒 / 既有会话失效 / 启用恢复（挂到既有 auth-matrix 集测风格）

## 2. API：用户生命周期

- [x] 2.1 `POST /admin/users`：用户名唯一（409）、密码 ≥8（400）、邮箱形状与 ≤256（400）、role 可选默认 user；bcrypt cost 12；创建后可登录
- [x] 2.2 `PATCH /admin/users/:id`：`password`（重置，旧密码失效）/ `email`（UPSERT user_notify_prefs kind=email）/ `disabled`（停用/启用）部分更新语义；拒绝停用自身（400）
- [x] 2.3 `GET /admin/users` 扩展回显 `email`（取 notify-prefs）与 `disabled`；显式列 SELECT 纪律不变（永不回 password_hash）
- [x] 2.4 账号管理写操作审计：动作与目标用户记档，不含密码材料（kind 命名按 Design Doc）
- [x] 2.5 API 集成测试：添加/重置/改邮箱/停用启用全路径 + 403/409/400 错误面 + 用户侧 `GET /me/notify-prefs` 回显一致

## 3. Web 管理页

- [x] 3.1 `api.ts` 增加用户管理调用（创建/更新/列表扩展字段）
- [x] 3.2 「用户管理」页：列表 + 搜索 + 添加表单（用户名/初始密码/邮箱）+ 行内操作（重置密码/改邮箱/停用启用，停用需确认）
- [x] 3.3 管理端导航入口（仅 admin 可见）与路由

## 4. 验证与收尾

- [x] 4.1 用新功能创建 3 个账号（wushichuan/wangwenrong/wangzhiqiang，初始密码 12345678，邮箱按用户提供）并登录验证
- [x] 4.2 `pnpm test:unit` 与相关集成测试全绿；`pnpm smoke` 通过
- [ ] 4.3 文档：`docs/kb-platform/` 补账号管理使用说明（含「管理员改邮箱后写覆盖」语义）
