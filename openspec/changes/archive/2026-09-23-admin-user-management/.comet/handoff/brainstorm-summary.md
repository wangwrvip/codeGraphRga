# Brainstorm Summary

- Change: admin-user-management
- Date: 2026-09-23

## 确认的技术方案

（1c 用户已确认全部方案，2026-09-23）

- 审计（用户已确认）：migration 放宽 `sync_events.project_id` 为可空（FK 保留），`AuditKind` 联合加 `'user-admin'`，`writeAudit` 的 `projectId` 参数放宽为 `number | null`（既有 51 调用方零改动）。账号管理写操作各记一条 `kind='user-admin'` 审计，detail 白名单 `{action, targetUserId, username, role}`，绝不含密码材料。
- 停用会话失效（代码事实推导，唯一满足 spec 的路径）：`SessionsGuard` 注入 DataSource，非 public 路由统一查 `users` 行（含 disabled/role），行缺失或 disabled → 401，否则写入 `req.user`；`RolesGuard` 改为复用 `req.user`（不再自查询库）。@Roles 路由查询数不变（1），非 @Roles 用户侧路由 0→1（停用即时失效的必要代价，主键查询）。
- 登录停用校验：`AuthService.verify` 的 SELECT 加 `disabled`，命中 → 401「账号已停用」（spec 明确要求明示）；`me()` 同步校验。

## 关键取舍与风险

- bcrypt 72 字节输入上限：密码上限取 72（MinLength 8 / MaxLength 72），防静默截断。
- username 不可改（PATCH 无此字段）：username 是 commits.author 评审结果通知的 exact-match 键，改名破坏历史映射。
- 重置密码不踢既有会话（session 无版本号）：已知限制记档；停用路径承担「即时失效」。
- sync_events.project_id 放宽后，项目时间线按 project_id 过滤天然不见 NULL 行（正确行为）；管理端若有全局事件视图需验证 NULL project_id 行渲染。

## 测试策略

- 集测（auth-matrix 风格）：admin CRUD 全路径 + 403/409/400 + 停用（登录拒/既有会话 401/历史保留）+ 改邮箱与 me/notify-prefs 一致 + 审计行存在且无密码材料 + RolesGuard 复用 req.user 的角色矩阵回归。
- smoke 跑通；E2E 手工：用新功能建 3 个账号（wushichuan/wangwenrong/wangzhiqiang）并登录验证。

## Spec Patch

无（spec 需求已覆盖停用提示、会话失效、错误面；审计属 proposal Impact 承诺，在 Design Doc 落实现，不新增 spec 需求）。
