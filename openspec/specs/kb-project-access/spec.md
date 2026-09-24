# kb-project-access Specification

## Purpose
TBD - created by archiving change group-project-access. Update Purpose after archive.
## Requirements
### Requirement: 项目可访问用户名单管理
系统 SHALL 提供项目级「可访问用户」名单管理：名单为用户粒度的白名单，admin 与该项目名单内的项目管理员 SHALL 可对项目添加/移除名单用户；名单变更 SHALL 即时生效（添加后该用户立即可见并可访问该项目，移除后立即失去可见性与访问）。名单管理 SHALL 采用整体替换语义（提交完整名单全量生效，保存即生效），移除用户 SHALL 连带清除其对该项目的订阅。名单变更 SHALL 写入审计（含操作者标识）。选人辅助面：admin SHALL 可用既有用户搜索；项目管理员 SHALL 可用字段收敛的受限选人查询（仅返回选人所需字段，不含全局用户管理面），不支持则不阻塞名单管理的其它路径。错误语义：不在名单中的普通用户调用名单端点 SHALL 与项目不存在同形返回（404，不泄露存在性）；入参非法（如含不存在的用户 id）返回 400。

#### Scenario: 整体替换一次性生效
- **WHEN** admin 对原名单为 {wushichuan, wangzhiqiang} 的项目提交只含 {wushichuan, wangwenrong} 的新名单
- **THEN** wangzhiqiang 被移除、wangwenrong 被添加，一次性生效

#### Scenario: 项目管理员维护名单
- **WHEN** 项目管理员（名单内用户）对该项目提交新名单
- **THEN** 整体替换生效，语义与 admin 操作一致，审计记录操作者为该项目管理员

#### Scenario: 添加用户即时生效
- **WHEN** admin 在项目 fgv100 的名单中添加用户 wushichuan
- **THEN** wushichuan 随即可在项目列表看到 fgv100 并可进入该项目

#### Scenario: 移除用户即时失效
- **WHEN** admin 将用户 wushichuan 从项目 fgv100 名单移除
- **THEN** wushichuan 立即不再可见 fgv100，项目级接口访问被拒；其对该项目的订阅一并清除，不再收到该项目后续动态推送

#### Scenario: 项目管理员移除自己
- **WHEN** 项目管理员在新名单中不包含自己并保存
- **THEN** 其立即失去该项目可见性与访问（语义与移除他人一致），级联清除其该项目订阅

#### Scenario: 项目管理员受限选人
- **WHEN** 项目管理员在名单管理中搜索用户
- **THEN** 受限选人查询返回匹配用户的选人必需信息（id/用户名等），不暴露全局管理面字段

#### Scenario: 停用用户保留名单
- **WHEN** 名单中的用户账号被停用后重新启用
- **THEN** 无需重新添加名单，该用户即恢复对该项目的可见性与访问

#### Scenario: 名单外用户调用
- **WHEN** 不在名单中的普通用户调用名单管理端点
- **THEN** 返回与项目不存在一致的响应（404），不产生任何副作用

#### Scenario: 非管理员调用
- **WHEN** user 角色调用名单管理端点
- **THEN** 该项目名单内用户（项目管理员）正常受理；名单外用户返回与项目不存在一致的 404，不产生任何副作用（旧「user 一律 403」语义随本 change 委托模型废止）

### Requirement: 白名单制默认封闭的可见性
项目 SHALL 默认仅对 admin 可见：未配置名单或用户不在名单中的普通用户 SHALL 不可见该项目（`GET /projects` 列表不含它）；admin SHALL 恒可见全部项目且管理端接口不受名单影响。

#### Scenario: 未配置名单的项目对 user 不可见
- **WHEN** 项目 fgv100 未配置任何名单，普通用户查看项目列表
- **THEN** 列表不含 fgv100

#### Scenario: 名单成员列表过滤
- **WHEN** 项目 fgv100 名单含 wushichuan，其登录查看项目列表
- **THEN** 列表含 fgv100；不含其不在名单中的其他项目

#### Scenario: admin 不受限
- **WHEN** admin 查看项目列表或调用管理端项目接口
- **THEN** 返回全部项目，行为与引入白名单之前一致

### Requirement: 未授权访问统一拦截
项目级用户侧接口（含历史、浏览、检索、订阅、评审、QA）与 MCP 工具 SHALL 对未授权用户统一拦截：普通用户访问未授权项目时 SHALL 与不存在的项目同形返回（不泄露项目存在性）；admin SHALL 不受拦截。

#### Scenario: 直连未授权项目
- **WHEN** 普通用户直接请求未授权项目的任意项目级用户侧接口（如提交历史）
- **THEN** 返回与项目不存在一致的响应（404），不返回任何项目数据

#### Scenario: MCP 工具同样受限
- **WHEN** 持 PAT 的普通用户通过 MCP 工具（`kb_explore`/`kb_svn_history`）访问其未授权的项目，或经 `kb_projects` 列出项目
- **THEN** 未授权项目不可访问、不出现在列表结果中，不泄露项目内容

### Requirement: 上线存量收紧
引入白名单后，全部存量项目 SHALL 收紧为仅 admin 可见（默认封闭语义天然成立，无需数据回填）；恢复用户访问的唯一途径是逐项目显式添加名单用户。

#### Scenario: 升级后存量项目收紧
- **WHEN** 部署本变更后，存量项目尚未配置任何名单
- **THEN** 普通用户不可见任何存量项目，直至被加入对应项目名单

### Requirement: 项目详情白名单管理界面
web 管理端 SHALL 在项目详情页右侧「项目资料」区提供白名单管理段：admin 与项目管理员（该项目名单内用户）可见可操作；展示当前名单并支持添加/移除用户。admin 的选人 SHALL 复用既有用户搜索能力，项目管理员的选人 SHALL 走受限选人查询。

#### Scenario: 名单段操作闭环
- **WHEN** admin 在项目详情「项目资料」区添加用户并保存
- **THEN** 名单段即时回显新成员，该用户的项目可见性随之生效

#### Scenario: 项目管理员名单段操作
- **WHEN** 项目管理员在项目详情「项目资料」区维护名单并保存
- **THEN** 名单段即时回显新名单，权限与订阅级联即时生效

