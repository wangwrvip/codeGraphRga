# kb-auth-credentials Specification

## Purpose
TBD - created by archiving change web-kb-platform-foundation. Update Purpose after archive.
## Requirements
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

### Requirement: SVN 凭据安全存储
项目 SVN 凭据 SHALL 以 AES-256-GCM 加密存储于数据库，主密钥从环境变量注入（不进库、不进代码仓库）；解密仅发生在 worker 执行 svn 命令时；任何 API 响应 SHALL 以掩码（***）返回凭据，每次解密使用 SHALL 记入 sync_events 审计。

#### Scenario: 凭据写入与回读
- **WHEN** 管理员保存项目 SVN 用户名/密码
- **THEN** 数据库中密文存储；后续 API 查询该项目仅返回掩码与"已配置"状态

#### Scenario: 主密钥缺失
- **WHEN** 服务启动时未配置主密钥环境变量且存在加密凭据
- **THEN** 启动失败并给出明确配置指引，不得以空密钥降级运行

### Requirement: 多项目独立凭据与证书
SVN 凭据 SHALL 按项目独立配置（支持不同项目使用不同账号/密码/证书）；凭据组成 SHALL 包含用户名、密码与可选证书（自签 CA 证书或客户端证书），证书文件 SHALL 加密存储且不落明文磁盘；worker 执行 svn 命令时按项目解密组装参数（--username/--password/--config-option 或证书选项）。

#### Scenario: 不同项目不同账号
- **WHEN** 项目 A 与项目 B 分别配置了各自的 SVN 账号
- **THEN** 两项目同步互不串扰，各自使用自己的凭据

#### Scenario: 证书参与认证
- **WHEN** 某项目的 SVN 服务器需要客户端证书或自签 CA
- **THEN** 该项目配置证书后同步成功；未配置时同步失败并提示证书缺失

### Requirement: 创建项目时采集凭据
管理端创建项目流程（录入 SVN 地址的同一表单/向导）SHALL 提供可选的凭据与证书录入：用户名/密码/证书上传（或留空表示匿名只读）；已创建项目 SHALL 支持后续补填或更换凭据。

#### Scenario: 创建时录入
- **WHEN** 管理员创建项目并填写 SVN 地址的同时提交账号与证书
- **THEN** 项目创建成功且凭据立即加密生效，首次导入即使用

#### Scenario: 事后补填
- **WHEN** 匿名项目改为需要认证
- **THEN** 管理员在项目设置中补填凭据后，下一次同步使用新凭据

