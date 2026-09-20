# code-review-workflow Specification

## Purpose
TBD - created by archiving change svn-commit-notify-review. Update Purpose after archive.
## Requirements
### Requirement: 评审创建与状态机
新提交 SHALL 按项目配置自动创建评审（状态 pending），评审状态机为 pending → reviewing → approved / rejected；状态流转 SHALL 仅由被指派评审人（或 admin）操作；评审完成 SHALL 通知提交人结果。

#### Scenario: 自动建评审
- **WHEN** 项目开启"自动评审"且新提交到达
- **THEN** 创建 pending 评审并按路由规则指派评审人，评审人收到指派通知

#### Scenario: 状态流转
- **WHEN** 评审人对 pending 评审添加评论并点击"通过"
- **THEN** 状态经 reviewing 变为 approved，提交人收到结果通知

### Requirement: 行级评论与 diff 视图
评审页 SHALL 展示提交 diff（复用 change 3 的 diff 组件与统一链接格式），支持对具体文件具体行添加评论；评论 SHALL 记录作者与时间。

#### Scenario: 行级评论
- **WHEN** 评审人点击 diff 中某行并输入评论
- **THEN** 评论锚定到该行，其他评审人可见并回复

### Requirement: 评审人路由与超时提醒
系统 SHALL 支持按目录/模块配置评审人路由规则（pattern → 评审人/组）；评审超过配置时限未完成 SHALL 发送提醒（可配置升级），时限与提醒渠道项目级可配。

#### Scenario: 路由命中
- **WHEN** 提交仅涉及 `driver/` 目录且存在该目录的路由规则
- **THEN** 评审指派给规则指定的评审人

#### Scenario: 超时提醒
- **WHEN** 评审 pending 超过 24 小时（示例配置）
- **THEN** 评审人收到提醒通知

