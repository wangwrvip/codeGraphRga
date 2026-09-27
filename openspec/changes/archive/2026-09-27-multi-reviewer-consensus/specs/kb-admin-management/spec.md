# kb-admin-management Delta

## MODIFIED Requirements

### Requirement: 产品与项目管理
系统 SHALL 提供产品（product）与项目（project）的管理能力：创建/编辑/停用产品（含名称与 kebab-case slug）、在产品下创建/编辑项目（含名称、slug、SVN 地址、可选凭据）；项目创建后 SHALL 落位到 `products/<product-slug>/<project-slug>/` 目录规范。项目编辑面 SHALL 按字段分级：基础设施字段（名称、slug、SVN 地址、凭据）仅 admin 可改；项目级配置字段（watchIntervalSec、quietHours、autoReview、defaultReviewerIds、reviewTimeoutHours、reviewEscalateHours、aiReviewEnabled、aiEngine、llmSummaryEnabled）SHALL 同时对 admin 与该项目名单内的项目管理员开放，字段级钳位与合并语义对所有操作者一致。评审人路由端点（GET/PUT `/admin/projects/:id/review-routes`）SHALL 同为 admin 与项目管理员开放（整体替换语义与校验口径不变）；名单外用户对这些管理动作 SHALL 得到与项目不存在一致的响应。项目创建仍仅 admin。

#### Scenario: 管理员创建项目
- **WHEN** 管理员填写项目名称 fgv100、选择产品 surveillance、填入 SVN 地址并提交
- **THEN** 系统创建 project 记录，工作目录路径解析为 `products/surveillance/fgv100/`

#### Scenario: slug 规范校验
- **WHEN** 提交的产品或项目 slug 不匹配 `^[a-z0-9]+(-[a-z0-9]+)*$`
- **THEN** 请求被拒绝并返回明确校验错误

#### Scenario: 项目管理员修改配置字段
- **WHEN** 名单内项目管理员对项目 PATCH 仅含 `watchIntervalSec` 与 `aiReviewEnabled`
- **THEN** 字段按既有钳位/合并语义落库并回显生效值，与 admin 操作结果一致

#### Scenario: 项目管理员提交基础设施字段被拒
- **WHEN** 项目管理员对项目 PATCH 含 name、svnUrl、credentials 或 hookToken 任一字段
- **THEN** 请求被拒绝且不产生任何部分更新，配置字段亦不落库

#### Scenario: 名单外用户配置请求同形拦截
- **WHEN** 不在名单中的普通用户对项目 PATCH 任意字段
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」），不泄露项目存在性

#### Scenario: 项目管理员维护评审人路由
- **WHEN** 名单内项目管理员 GET/PUT 该项目的 review-routes（PUT 为整体替换）
- **THEN** 读写语义、校验口径与 admin 完全一致（200 返回规则列表）

#### Scenario: 名单外用户评审人设置同形拦截
- **WHEN** 不在名单中的普通用户调用项目的 review-routes 端点
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」），不产生任何副作用
