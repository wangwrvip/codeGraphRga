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
