# web-nav-shell Specification

## Purpose
TBD - created by archiving change web-ui-refresh. Update Purpose after archive.
## Requirements
### Requirement: 左侧树形导航布局壳
Web 管理端 SHALL 以左侧固定树形菜单（分组子菜单 + 菜单项）作为全局导航，取代原顶部 `el-header` 横条；内容区 SHALL 占据侧栏右侧全部宽度并渲染路由视图。登录页 SHALL 保持无导航的独立布局。

#### Scenario: 登录后进入全站任意页面
- **WHEN** 已登录用户访问除 `/login` 外的任意路由
- **THEN** 页面呈现左侧树形菜单与右侧内容区，顶部不再出现导航条

#### Scenario: 登录页无导航
- **WHEN** 未登录用户访问 `/login`
- **THEN** 页面不渲染侧栏导航，呈现独立的全屏登录布局

### Requirement: 当前路由菜单高亮
侧栏菜单 SHALL 高亮当前路由对应的菜单项；对无专属菜单项的动态路由（如项目详情、评审详情、浏览页、历史/diff 页），SHALL 归属到其入口菜单项（项目列表/评审）高亮。

#### Scenario: 访问有专属菜单项的页面
- **WHEN** 用户访问 `/reviews`
- **THEN** 评审菜单项处于激活高亮状态

#### Scenario: 访问动态路由详情页
- **WHEN** 用户访问 `/projects/123` 或 `/reviews/45`
- **THEN** 侧栏分别高亮「项目」与「评审」菜单项

### Requirement: 管理菜单按角色可见
产品管理与用户管理入口 SHALL 仅对 admin 角色可见；普通用户 SHALL 不渲染该分组。

#### Scenario: 普通用户
- **WHEN** role=user 的用户查看侧栏
- **THEN** 侧栏不出现产品管理与用户管理入口

#### Scenario: 管理员
- **WHEN** role=admin 的用户查看侧栏
- **THEN** 侧栏出现管理分组及其两个入口

### Requirement: 通知未读角标
通知菜单项 SHALL 显示服务端未读数角标（大于 99 显示 99+），未读数为 0 时 SHALL 隐藏角标；取数逻辑与现状一致（路由变化时拉取最小请求、失败静默）。

#### Scenario: 存在未读通知
- **WHEN** 服务端返回 unread=3
- **THEN** 通知菜单项显示角标 3

#### Scenario: 无未读
- **WHEN** 服务端返回 unread=0 或请求失败
- **THEN** 通知菜单项不显示角标

### Requirement: 退出登录入口
侧栏 SHALL 提供退出入口；点击后 SHALL 调用 `/auth/logout` 并跳转 `/login`。

#### Scenario: 退出
- **WHEN** 用户点击退出
- **THEN** 系统调用登出接口并导航到 `/login`

