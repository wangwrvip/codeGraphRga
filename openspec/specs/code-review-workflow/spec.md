# code-review-workflow Specification

## Purpose
TBD - created by archiving change svn-commit-notify-review. Update Purpose after archive.
## Requirements
### Requirement: 评审创建与状态机
新提交 SHALL 按项目配置自动创建评审（状态 pending），并按评审人设置指派评审人（路由首条命中规则的评审人**全员**指派、未命中回落项目默认评审人名单，均支持多人）；评审状态机为 pending → reviewing → approved / rejected，且 SHALL 以**多票全票共识**定稿：每名被指派评审人独立表态（通过/驳回），**全部通过**才 approved，**任一驳回** SHALL 立即将评审整体置为 rejected（其余评审人无须再表态）；表态权 SHALL 仅属于被指派评审人（admin 不具有越过全票的一票定稿权）；已表态者重复表态 SHALL 被拒绝；单人指派的评审表态即终态（全票语义的退化情形）。评审完成 SHALL 通知提交人结果：配置 `KB_SVN_AUTHOR_EMAIL_DOMAIN` 时按「评审结果报告邮件」要求以规则推导邮箱直发报告邮件（**取代**平台账号映射通知），未配置时按平台账号映射通知提交人（映射不到落 admin 兜底）。

#### Scenario: 自动建评审
- **WHEN** 项目开启"自动评审"且新提交到达，命中的路由规则（或回落到的默认名单）含多名评审人
- **THEN** 创建 pending 评审并把全部评审人指派为被指派人，各自收到指派通知

#### Scenario: 状态流转
- **WHEN** 被指派评审人对评审逐人表态
- **THEN** 个人表态（通过/驳回）逐人落库并驱动聚合：未到全票保持非终态、全票通过置 approved、任一驳回立即置 rejected；定稿时提交人收到结果通知、超时提醒任务撤销

#### Scenario: 全票通过
- **WHEN** 两名被指派评审人先后均点「通过」
- **THEN** 第一人通过后评审保持非终态，第二人通过后评审置为 approved

#### Scenario: 一票否决
- **WHEN** 任一被指派评审人点「驳回」（其余评审人尚未表态）
- **THEN** 评审立即整体置为 rejected，其余评审人无须再表态，提交人收到结果通知

#### Scenario: 非指派人表态被拒
- **WHEN** 非被指派用户（含 admin）尝试对评审表态
- **THEN** 请求被拒绝（403），评审状态与既有表态不受影响

#### Scenario: 重复表态冲突
- **WHEN** 已表态的被指派评审人再次提交表态
- **THEN** 请求被拒绝（409），既有表态不变

#### Scenario: 单人指派退化
- **WHEN** 评审仅指派一名评审人且其表态
- **THEN** 表态即时决定终态（通过即 approved、驳回即 rejected），与全票语义一致

#### Scenario: 评审页逐人进度
- **WHEN** 评审处于非终态且部分评审人已表态
- **THEN** 评审页展示逐人进度（每名评审人的表态状态与 X/Y 已通过计数），被指派评审人可对自己提交表态

### Requirement: 行级评论与 diff 视图
评审页 SHALL 展示提交 diff（复用 change 3 的 diff 组件与统一链接格式），支持对具体文件具体行添加评论；评论 SHALL 记录作者与时间。

#### Scenario: 行级评论
- **WHEN** 评审人点击 diff 中某行并输入评论
- **THEN** 评论锚定到该行，其他评审人可见并回复

### Requirement: 评审人路由与超时提醒

系统 SHALL 支持项目级评审人设置：**简单名单**（项目默认评审人，多人）与可选的按目录/模块路由规则（pattern → 评审人多人，priority 越小越优先、首条命中规则全员指派且不做并集、未命中回落名单）；设置面 SHALL 对 admin 与该项目名单内的项目管理员开放（名单外用户得到与项目不存在一致的 404）。设置进名单/路由的评审人 SHALL 自动订阅该项目动态（后续提交通知与订阅者同口径）。评审超过配置时限未定稿 SHALL 仅提醒**尚未表态**的被指派评审人（可配置升级；升级 SHALL 提醒 admin 且每笔评审最多一次）；时限与提醒渠道项目级可配。

项目停用后，该项目**已排定的**评审超时提醒与升级 SHALL 静默：SHALL NOT 发出提醒或升级通知。该静默 SHALL NOT 改变任何评审状态——评审的定稿与流转权始终在人手里，停用不代人做决定。

#### Scenario: 路由命中
- **WHEN** 提交仅涉及 `driver/` 目录且存在该目录的路由规则（规则评审人为多人）
- **THEN** 评审指派给该规则指定的全部评审人

#### Scenario: 超时提醒
- **WHEN** 评审 pending/reviewing 超过 24 小时（示例配置）且已有部分评审人表态
- **THEN** 仅未表态的评审人收到提醒通知，已表态者不再被催

#### Scenario: 超时升级
- **WHEN** 评审超过时限仍未定稿触发升级
- **THEN** admin 收到升级提醒（alert 级），且该评审的升级最多发生一次

#### Scenario: 项目管理员维护评审人设置
- **WHEN** 项目管理员在项目详情「评审人设置」中修改默认评审人名单或路由规则
- **THEN** 设置保存后对该项目后续新建评审生效（整体替换语义、校验口径与 admin 一致）

#### Scenario: 评审人自动订阅项目动态
- **WHEN** 评审人被设置进项目默认名单或路由规则
- **THEN** 该评审人自动订阅此项目，后续提交动态通知与订阅者同口径送达

#### Scenario: 停用项目的超时提醒静默
- **WHEN** 已停用项目的某笔待定稿评审到达提醒时限或升级时限
- **THEN** 不产生提醒与升级通知，且该评审状态保持原样（不被自动定稿、否决或关闭）

#### Scenario: 恢复后新排定的超时提醒正常
- **WHEN** 项目恢复后，其后到期的评审提醒时限
- **THEN** 提醒与升级按既有口径正常工作（仅未表态的被指派评审人收到提醒）

### Requirement: 评审列表排序

评审列表查询（`GET /reviews`，评审页数据源）SHALL 按**创建时间倒序**返回（最新评审在前），并以 `id` 倒序作稳定并列序（同刻创建的评审间分页稳定）；排序口径 SHALL 与项目过滤（跨项目混排时同样按创建时间可比）无关地成立。过滤（项目/状态/我的）与分页语义不受排序变更影响。

#### Scenario: 跨项目混排按创建时间

- **WHEN** 评审列表包含多个项目的评审，且某项目高修订号的评审创建时间早于另一项目低修订号的评审
- **THEN** 列表按创建时间倒序返回（后创建的在前），不按项目内修订号排序

#### Scenario: 同刻并列稳定分页

- **WHEN** 多条评审创建时间相同（时间戳精度内并列）
- **THEN** 这些评审按 `id` 倒序排列，翻页时顺序稳定不抖动

### Requirement: 评审结果报告邮件
配置 `KB_SVN_AUTHOR_EMAIL_DOMAIN`（svn author 邮箱域名，如 `four-faith.com`）后，评审到达终态时系统 SHALL 向**规则推导邮箱**发送结构化「代码 Review 报告」邮件：收件地址 = svn author 剥尾部数字（`[0-9]+$`）+ `@<域名>`（如 `wangwenrong260601` → `wangwenrong@four-faith.com`），不依赖平台账号——author 命中平台账号时也**只发规则邮箱**，不再写提交者站内信/偏好渠道。报告 SHALL 覆盖：评审编号（#id 与 r<revision>）、项目名与 svn 地址、变更范围（提交数/文件数）、审查人（被指派用户名，`ai_state='done'` 时附 AI 引擎）、审查时间（创建→定稿）、AI 审查意见统计（`[error]/[warn]/[info]` 前缀 → 严重/一般/建议）与明细、人工审查意见与各人表态、风险与阻塞项（AI error 类意见；`ai_state='unavailable'` 时写明原因）、审查结论（approved=通过、rejected=需修改后通过）。邮件 SHALL 经该项目已启用的 email 渠道发出（凭据解密收口在 worker，api 只投队列载荷）。未配置该变量时功能整体关闭，评审结果通知维持平台账号映射的现状行为。

#### Scenario: 规则邮箱直发
- **WHEN** `KB_SVN_AUTHOR_EMAIL_DOMAIN=four-faith.com`，提交 author 为 `wangwenrong260601`（平台无同名账号）的评审到达终态 approved
- **THEN** 以项目 email 渠道向 `wangwenrong@four-faith.com` 发出报告邮件，含上述全部字段与「通过」结论，并留审计 ok 记录

#### Scenario: 命中平台账号也只发规则邮箱
- **WHEN** 域名已配置且 author 恰与某平台账号精确匹配
- **THEN** 仍只发规则推导邮箱的报告邮件，不给该平台账号写站内信/偏好渠道推送

#### Scenario: 未配置域名维持现状
- **WHEN** `KB_SVN_AUTHOR_EMAIL_DOMAIN` 未配置或为空
- **THEN** 评审结果通知走平台账号精确匹配路径（命中投 direct 通知；映射不到落 admin 兜底站内信 + 审计），不产生报告邮件

#### Scenario: 推导为空兜底
- **WHEN** 域名已配置但 author 剥尾部数字后为空（如全数字）
- **THEN** 不发邮件，写 admin 站内信与审计留痕（含原因与 author），不静默丢弃

#### Scenario: 无渠道或发送失败兜底
- **WHEN** 报告邮件待发但项目未配置/未启用 email 渠道，或 SMTP 发送在重试耗尽后仍失败
- **THEN** 写 admin 站内信与 error 审计（含推导地址与失败原因），不静默丢弃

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

