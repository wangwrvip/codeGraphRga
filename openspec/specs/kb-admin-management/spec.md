# kb-admin-management Specification

## Purpose
TBD - created by archiving change web-kb-platform-foundation. Update Purpose after archive.
## Requirements
### Requirement: 产品与项目管理
系统 SHALL 提供产品（product）与项目（project）的管理能力：创建/编辑/停用产品（含名称与 kebab-case slug）、在产品下创建/编辑项目（含名称、slug、SVN 地址、可选凭据）；项目创建后 SHALL 落位到 `products/<product-slug>/<project-slug>/` 目录规范。

#### Scenario: 管理员创建项目
- **WHEN** 管理员填写项目名称 fgv100、选择产品 surveillance、填入 SVN 地址并提交
- **THEN** 系统创建 project 记录，工作目录路径解析为 `products/surveillance/fgv100/`

#### Scenario: slug 规范校验
- **WHEN** 提交的产品或项目 slug 不匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`
- **THEN** 请求被拒绝并返回明确校验错误

### Requirement: 导入触发与同步状态监控
系统 SHALL 允许管理员对项目触发导入（首次 svn checkout）与手动同步（svn update），并 SHALL 展示每个项目的同步状态：当前 revision、最近同步时间、svn/索引进度、失败原因（来自 sync_events）。

#### Scenario: 页面触发导入
- **WHEN** 管理员在项目页点击"导入"
- **THEN** 系统入队 svn-sync 任务，任务完成后工作副本与项目索引建成，页面状态更新

#### Scenario: 同步失败可见
- **WHEN** 某项目 svn update 失败（网络/凭据）
- **THEN** 项目状态置为 error，失败详情写入 sync_events 并在管理端可见，重试按钮可用

