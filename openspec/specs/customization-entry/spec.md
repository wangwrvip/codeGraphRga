# customization-entry Specification

## Purpose
TBD - created by archiving change customization-entry. Update Purpose after archive.

## Requirements

### Requirement: customizer 角色与准入隔离
平台 SHALL 支持 `users.role = 'customizer'`（第三档，与 admin/user 并列）；用户管理页 SHALL 支持创建该角色账号。customizer MUST 被一切既有 `@Roles('admin','user')` / `@Roles('admin')` 端点拒绝（403），项目访问守卫对其 404 同形——即 customizer 不获得任何项目侧或管理侧能力。新顶层 `/customizations` 端点族 MUST 挂 `@Roles('admin','customizer')`（admin 可代用，普通 user 不可用）。

#### Scenario: 角色隔离
- **WHEN** customizer 调用任何 /admin/projects、/projects/:id、评审、QA 写面等既有端点
- **THEN** 403 或 404 同形，与未授权普通用户不可区分

#### Scenario: 准入口径
- **WHEN** 普通 user 访问 /customizations 端点族
- **THEN** 403；customizer 与 admin 可用

### Requirement: 项目设备型号登记
项目 SHALL 有 `models TEXT[]` 字段（可空数组），由**平台管理员**在项目详情页维护（admin-only，同停用/凭据口径）；型号语义为项目下的设备型号（如 fgv100 ↔ [f9164-v200v2, f9164-v200, NVR120]）。型号登记 MUST 归一（trim/去空/去重/排序，同台账 models 规则）。

#### Scenario: 管理员登记
- **WHEN** admin 在项目详情提交型号清单 [" f9164-v200 ", "NVR120", "f9164-v200"]
- **THEN** 落库为 ["NVR120","f9164-v200"]（去空格/去重/排序），非 admin 请求被拒

### Requirement: 型号下拉与项目解析
GET /customizations/models MUST 返回跨项目聚合的登记型号清单，每项含型号、项目 id/名称；**停用项目的型号 MUST 排除**；同名型号出现在多个项目时 MUST 带项目名供消歧（创建时若型号命中多个项目，请求须显式带 projectId，否则 400）。POST 创建 MUST：型号未登记 → 400「型号未登记」；命中项目停用 → 409「项目已停用」；解析成功后复用既有台账创建逻辑（归一/三元组唯一校验/审计）并写 `created_by = 当前用户`；条目 models = [所选型号]。

#### Scenario: 下拉数据
- **WHEN** fgv100 登记 [f9164-v200, NVR120]、fg100 登记 [f9164-v200]、某停用项目登记 [X1]
- **THEN** models 返回 f9164-v200（两项目两条，带项目名）与 NVR120（一条），X1 不出现

#### Scenario: 创建链路
- **WHEN** customizer 选 f9164-v200（唯一命中 fgv100）提交定制号+日期
- **THEN** 条目落 fgv100 台账，models=[f9164-v200]，created_by=该用户，审计照写；三元组冲突 409

### Requirement: 我的条目与编辑边界

GET /customizations/mine MUST 仅返回 `created_by = 当前用户` 的条目（跨项目，附项目名称；admin 调用时同样只看自己创建的——admin 的全量视图走项目侧）。PUT /customizations/:cid MUST 仅允许编辑 `created_by = 当前用户` 的条目；他人/存量 NULL 条目 → 404 同形「定制条目不存在」；编辑复用全量字段与归一校验；命中停用项目 409。录入员面的上传件端点族 `/customizations/entries/:cid/docs` MUST 与该边界同口径：仅 `created_by = 当前用户` 的条目可上传/下载/删除上传件，他人或存量 NULL 条目 404 同形；命中停用项目 409。修订关联（增删 revision）MUST NOT 出现在本端点族——那是项目侧台账的能力。

#### Scenario: 编辑边界

- **WHEN** customizer 尝试编辑另一录入员创建的条目或存量 NULL 条目
- **THEN** 404「定制条目不存在」（同形防枚举）

#### Scenario: 我的列表

- **WHEN** 录入员在 3 个项目各建有条目
- **THEN** mine 一次返回全部并逐条标注项目名；他人的条目不可见

#### Scenario: 上传件边界

- **WHEN** customizer 对他人条目调用 /customizations/entries/:cid/docs 的上传或删除
- **THEN** 404「定制条目不存在」（同形防枚举），磁盘与库零写入

### Requirement: 录入页面

web SHALL 提供 `/customization-entry` 页面（「协作」组菜单，仅 admin/customizer 可见）：设备型号下拉（含项目名消歧展示）+ 定制号 + 定制日期必填；**类别为固定下拉（简易定制 / 小定制 / 大定制，可清空）**；客户名/摘要/状态/发布记录可空后补（文档仅经平台上传件维护，无路径/外链输入）；下方「我的条目」列表（号/型号/日期/状态/所在项目）支持编辑（弹窗复用既有表单组件语义）。「我的条目」与编辑弹窗 MUST 展示该条目的平台上传件列表（文件名/大小/上传人/时间），并提供上传/下载/删除操作（限自己创建的条目）。页面 MUST NOT 提供修订关联、CSV 导入、全局浏览入口。

#### Scenario: 录入走查

- **WHEN** customizer 登录 → 录入页选型号填号与日期提交
- **THEN** 创建成功提示 + 「我的条目」出现新行（带项目名）；刷新后仍在

#### Scenario: 类别下拉

- **WHEN** 录入页与编辑弹窗填写类别
- **THEN** 只能从 简易定制/小定制/大定制 三值中选择或清空

#### Scenario: 录入员上传文档

- **WHEN** customizer 在「我的条目」中对自己刚创建的条目上传《需求说明.pdf》并随后下载
- **THEN** 列表出现该文件且元数据完整，下载内容与上传一致
