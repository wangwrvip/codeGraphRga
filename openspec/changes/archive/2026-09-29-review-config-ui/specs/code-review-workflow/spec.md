# Delta Spec: code-review-workflow

## ADDED Requirements

### Requirement: 项目详情页评审配置入口

项目详情页管理卡（admin 与项目管理员可见）MUST 提供评审触发与时限的配置入口，替代此前
API-only 的管理方式；后端语义 MUST 保持不变（`PATCH /admin/projects/:id`）。

#### Scenario: 管理员开启自动评审

- **WHEN** 项目管理员在项目详情页管理卡把「自动评审」开关打开并点保存
- **THEN** 前端提交 `PATCH /admin/projects/:id`（body 含 `autoReview: true`），成功提示已保存
- **AND** 之后的提交批次由 commit-review 链自动建评审并按路由/默认名单指派（既有提交不追溯）

#### Scenario: 配置评审时限与升级时限

- **WHEN** 管理员填写「评审时限(小时)」与「升级时限(小时)」并保存
- **THEN** 两个值随同一 PATCH 提交（`reviewTimeoutHours` / `reviewEscalateHours`）
- **AND** 输入清空时提交 `null`：清除项目级覆盖、回落全局默认（升级时限 null 时与评审时限相同）

#### Scenario: 编辑中不被轮询覆盖

- **WHEN** 项目行 5s 轮询刷新返回
- **THEN** 配置块的本地编辑副本不被覆盖（仅首次拿到项目行时初始化；服务端值只在保存成功后回来）

#### Scenario: 保存失败提示

- **WHEN** PATCH 请求失败（如权限不足）
- **THEN** 页面弹出保存失败提示，不改变服务端状态
