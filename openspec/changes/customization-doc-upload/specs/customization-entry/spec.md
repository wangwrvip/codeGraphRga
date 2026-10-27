# customization-entry — delta

## MODIFIED Requirements

### Requirement: 我的条目与编辑边界

GET /customizations/mine MUST 仅返回 `created_by = 当前用户` 的条目（跨项目，附项目名称；admin 调用时同样只看自己创建的——admin 的全量视图走项目侧）。PUT /customizations/:cid MUST 仅允许编辑 `created_by = 当前用户` 的条目；他人/存量 NULL 条目 → 404 同形「定制条目不存在」；编辑复用全量字段与归一校验（含文档关联词法校验）；命中停用项目 409。录入员面的上传件端点族 `/customizations/entries/:cid/docs` MUST 与该边界同口径：仅 `created_by = 当前用户` 的条目可上传/下载/删除上传件，他人或存量 NULL 条目 404 同形；命中停用项目 409。修订关联（增删 revision）MUST NOT 出现在本端点族——那是项目侧台账的能力。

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

web SHALL 提供 `/customization-entry` 页面（「协作」组菜单，仅 admin/customizer 可见）：设备型号下拉（含项目名消歧展示）+ 定制号 + 定制日期必填；**类别为固定下拉（简易定制 / 小定制 / 大定制，可清空）**；客户名/摘要/状态/发布记录/文档关联可空后补；下方「我的条目」列表（号/型号/日期/状态/所在项目）支持编辑（弹窗复用既有表单组件语义）。「我的条目」与编辑弹窗 MUST 展示该条目的平台上传件列表（文件名/大小/上传人/时间），并提供上传/下载/删除操作（限自己创建的条目）。页面 MUST NOT 提供修订关联、CSV 导入、全局浏览入口。

#### Scenario: 录入走查

- **WHEN** customizer 登录 → 录入页选型号填号与日期提交
- **THEN** 创建成功提示 + 「我的条目」出现新行（带项目名）；刷新后仍在

#### Scenario: 类别下拉

- **WHEN** 录入页与编辑弹窗填写类别
- **THEN** 只能从 简易定制/小定制/大定制 三值中选择或清空

#### Scenario: 录入员上传文档

- **WHEN** customizer 在「我的条目」中对自己刚创建的条目上传《需求说明.pdf》并随后下载
- **THEN** 列表出现该文件且元数据完整，下载内容与上传一致
