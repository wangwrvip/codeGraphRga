# kb-admin-management Specification

## Purpose
TBD - created by archiving change web-kb-platform-foundation. Update Purpose after archive.
## Requirements
### Requirement: 产品与项目管理

系统 SHALL 提供产品（product）与项目（project）的管理能力：创建/编辑/停用产品（含名称与 kebab-case slug）、在产品下创建/编辑项目（含名称、slug、SVN 地址、可选凭据）；项目创建后 SHALL 落位到 `products/<product-slug>/<project-slug>/` 目录规范。项目编辑面 SHALL 按字段分级：基础设施字段（名称、slug、SVN 地址、凭据）仅 admin 可改；项目级配置字段（watchIntervalSec、quietHours、autoReview、defaultReviewerIds、reviewTimeoutHours、reviewEscalateHours、aiReviewEnabled、aiEngine、llmSummaryEnabled）SHALL 同时对 admin 与该项目名单内的项目管理员开放，字段级钳位与合并语义对所有操作者一致。评审人路由端点（GET/PUT `/admin/projects/:id/review-routes`）SHALL 同为 admin 与项目管理员开放（整体替换语义与校验口径不变）；名单外用户对这些管理动作 SHALL 得到与项目不存在一致的响应。项目创建仍仅 admin。

项目 SHALL 支持**停用与恢复**（可逆操作，非删除）：停用位 SHALL 属上述基础设施字段分级，**仅 admin 可停用/恢复**；停用 SHALL 记录停用时刻，恢复 SHALL 清除该时刻。停用 SHALL NOT 删除项目或其任何历史数据（commits、reviews、sync_events、工作副本均保留），SHALL NOT 改变项目同步状态字段（status/indexStatus）的语义与写入归属，SHALL NOT 阻断项目数据的读取。停用是否生效 SHALL 对管理端可见：停用时刻 SHALL 由项目资源自身的响应字段承载，停用原因 SHALL 可在该项目的同步事件时间线中读到。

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

#### Scenario: 管理员停用停止维护的项目
- **WHEN** 管理员对已停止维护、仍有历史数据的项目提交停用并填写停用原因
- **THEN** 停用时刻落库并在项目详情与列表响应中回显，项目及其历史数据（commits/reviews/sync_events/工作副本）完整保留，停用原因可在该项目的同步事件时间线中读到

#### Scenario: 管理员恢复已停用项目
- **WHEN** 管理员对已停用项目提交恢复
- **THEN** 停用时刻被清除，项目回到停用前的行为（自动轮询与手动触发恢复可用），历史数据与索引不受影响

#### Scenario: 项目管理员停用被拒
- **WHEN** 名单内项目管理员对项目 PATCH 提交停用或恢复字段
- **THEN** 请求被拒绝（403），不产生任何部分更新，同请求内的配置字段亦不落库

#### Scenario: 停用与恢复幂等
- **WHEN** 管理员对已停用项目再次提交停用，或对启用中项目提交恢复
- **THEN** 请求成功且不产生重复副作用，停用时刻保持首次停用时的值不被刷新

### Requirement: 导入触发与同步状态监控

系统 SHALL 允许对项目触发导入（首次 svn checkout，仅 admin）与手动同步（svn update，admin 与该项目名单内的项目管理员均可），并 SHALL 展示每个项目的同步状态（当前 revision、最近同步时间、svn/索引进度、失败原因，来自 sync_events）给 admin 与项目管理员。

已停用项目 SHALL 拒绝一切手动触发（导入、同步、重建索引），一律返回与「项目索引未就绪」同族的冲突状态（409）且不产生任何任务——冲突判定 SHALL NOT 伪装成权限不足（403），因为对 admin 而言该状态同样成立。停用项目的同步状态与历史 SHALL 仍可读。

#### Scenario: 页面触发导入
- **WHEN** 管理员在项目页点击"导入"
- **THEN** 系统入队 svn-sync 任务，任务完成后工作副本与项目索引建成，页面状态更新

#### Scenario: 项目管理员触发同步
- **WHEN** 名单内项目管理员触发该项目同步或重建索引
- **THEN** 系统入队任务并返回受理标识（202），后续流程与 admin 触发一致

#### Scenario: 项目管理员触发导入被拒
- **WHEN** 项目管理员（非 admin）触发首次导入
- **THEN** 请求被拒绝（403），不产生任何任务

#### Scenario: 名单外用户触发同形拦截
- **WHEN** 不在名单中的普通用户触发同步/重建索引或查询同步历史
- **THEN** 返回与项目不存在一致的响应（404「项目不存在」）

#### Scenario: 同步失败可见
- **WHEN** 某项目 svn update 失败（网络/凭据）
- **THEN** 项目状态置为 error，失败详情写入 sync_events 并在管理端可见（admin 与项目管理员），重试按钮可用

#### Scenario: 停用项目触发被拒
- **WHEN** 管理员或名单内项目管理员对已停用项目触发导入、同步或重建索引
- **THEN** 请求被拒绝（409 冲突状态），不产生任何任务；项目恢复后同样的触发恢复正常受理

#### Scenario: 停用项目同步状态仍可读
- **WHEN** 管理员或名单内项目管理员查询已停用项目的同步事件
- **THEN** 返回其历史事件（含停用与恢复动作自身的审计行），不因停用被拦截或隐藏

