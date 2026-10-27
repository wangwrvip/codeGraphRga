# customization-docs Specification

## Purpose
TBD - created by archiving change customization-doc-upload. Update Purpose after archive.

## Requirements

### Requirement: 存储模型与目录布局

上传件 SHALL 由平台存储在独立于 SVN 工作副本的文件系统目录（uploads 根，经 `KB_UPLOAD_ROOT` 配置，默认值须在无配置时也可运行），PG 新表 `customization_docs` MUST 只存元数据（条目引用、原始文件名、相对存储键、字节数、内容类型、sha256、上传人、时间），绝不把文件二进制写入数据库。存储键 MUST 为相对 uploads 根的路径且库级唯一；目录 MUST 按 `customizations/<project_id>/<customization_id>/<文件名>` 分层——路径段 MUST 只含服务端生成的值（数据库主键与随机文件标识），客户端输入 MUST NOT 进入存储路径任何一段。同一定制号不同型号/日期的条目是不同条目行，MUST 各自独立目录互不干扰；条目业务字段（定制号/型号/日期）可编辑而上传件 MUST NOT 因此迁移。

#### Scenario: 同号多变体隔离

- **WHEN** 同一定制号、不同型号的两个条目各自上传同名文件《定制需求文档.doc》
- **THEN** 两个文件落入各自条目的独立目录，互不覆盖，各自可下载且内容与上传一致

#### Scenario: 业务字段编辑不搬文件

- **WHEN** 已有上传件的条目修改定制号或型号保存成功
- **THEN** 上传件存储键不变、仍可正常下载

### Requirement: 上传行为与限制

上传 MUST 接受 multipart 文件并直接落盘（不整块进内存），成功顺序 MUST 为先落盘成功再写库行；写库失败（如项目停用 409）时 MUST 回收已落盘文件。上传件数与体积 MUST 受限：单文件 ≤50MB、每条目 ≤20 个、仅允许白名单类型（办公文档与通用归档格式），超限或类型不符 MUST 以中文 400 拒绝且零残留。原始文件名 MUST 经服务端清洗（去路径分隔符与控制字符）后仅作展示存储。上传成功 MUST 写审计 `sync_events.kind='customization'`（事件 `doc-upload`，detail 含文件名/字节数，不含文件内容）。

#### Scenario: 成功上传

- **WHEN** 项目管理员在台账详情卡上传 8MB 的《FF0220…-需求文档.docx》
- **THEN** 列表新增一行（文件名/大小/上传人/时间），磁盘出现对应文件，审计新增 doc-upload 行

#### Scenario: 超限与类型拒绝

- **WHEN** 上传 60MB 文件，或上传 .exe 文件
- **THEN** 中文 400 拒绝，列表与磁盘零残留，无审计写入

### Requirement: 下载行为

下载 MUST 以流式响应返回文件内容，`Content-Disposition` MUST 为 `attachment` 且携带 RFC 5987 编码的原始文件名（中文不乱码）；文件不存在于磁盘时 MUST 返回 410（库行在而文件丢）或明确中文错误，不得回空文件。

#### Scenario: 中文文件名下载

- **WHEN** 下载上传件《定制需求文档.doc》
- **THEN** 浏览器以原文件名保存，内容与上传字节一致

### Requirement: 删除与生命周期

删除单文件 MUST 在事务内删库行并写审计（事件 `doc-delete`），事务提交后 best-effort 删除物理文件；物理删除失败 MUST 不影响响应正确性，由孤儿清扫兜底（磁盘上无库行对应的文件 MUST 可被回收，不误删有行文件）。删除条目时 MUST 级联删除其全部上传件库行并回收物理文件。删除上传件 = 解除关联并删除文件本身（无「仅解除关联保留文件」形态）。

#### Scenario: 单删与兜底

- **WHEN** 删除一个上传件且物理文件删除因权限问题失败
- **THEN** 接口返回成功、列表即时消失，孤儿清扫在后续运行中回收该文件

### Requirement: 两条权限面的访问控制

台账面端点族 `/admin/projects/:id/customizations/:cid/docs` MUST 与既有台账写面同口径：平台管理员与项目名单内管理员可用，名单外 404 同形，未登录 401，项目停用时全部写端点 409、读端点不闸。录入员面端点族 `/customizations/entries/:cid/docs` MUST 挂管理员与 customizer 角色，且仅限 `created_by = 当前用户` 的条目；他人或存量 NULL 条目 MUST 404 同形「定制条目不存在」。customizer MUST 继续不获得任何项目侧能力（不进白名单、不触 ProjectAccessGuard 面）。

#### Scenario: 录入员边界

- **WHEN** customizer 对他人条目调用上传/下载/删除
- **THEN** 一律 404「定制条目不存在」（同形防枚举）

#### Scenario: 停用闸

- **WHEN** 项目停用后经台账面上传或删除文档
- **THEN** 409「项目已停用」；下载列表不受阻

### Requirement: 经 web 前端的可达性

上传与下载 MUST 经 web 前端（nginx 反代 `/api/`）同样可用：反向代理的请求体上限 MUST 配置为不低于单文件上限（默认 1MB 的隐式上限 MUST 被显式覆盖），否则 >1MB 文件经 web 必 413 属不可接受。部署 MUST 在 api 服务挂载 uploads 卷并透传 `KB_UPLOAD_ROOT`（compose 显式白名单）；worker 与 mcp MUST NOT 挂载 uploads 卷。uploads 目录 MUST 纳入服务器备份（与 PG 数据卷并列为平台数据）。

#### Scenario: 大文件经 web 前端

- **WHEN** 经 web 8080 上传 30MB 文件
- **THEN** 上传成功（不被反代 413 截断）
