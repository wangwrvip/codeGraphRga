# Comet Design Handoff

- Change: customization-doc-upload
- Phase: design
- Mode: compact
- Context hash: be1d12b34c50225adf164ac1382f2e1a9307e0566f0a2ead5a2dc792c4f5cff3

Generated-by: comet-handoff.sh

OpenSpec remains the canonical capability spec. This handoff is a deterministic, source-traceable context pack, not an agent-authored summary.

## openspec/changes/customization-doc-upload/proposal.md

- Source: openspec/changes/customization-doc-upload/proposal.md
- Lines: 1-37
- SHA256: 0aaa8e73a33a8318308bbcc3bcc4c825bfb46233d4194587bcb6b166c9445469

```md
# Proposal

## Why

定制文档关联目前只有两种形态：项目相对路径（指向 SVN 工作副本内的文件，跳 /browse 查看）与 http(s) 外链。文档若不在仓库里、也没有公网 URL，就没有第三条路可走——录入员和项目管理员拿到的往往是一个本地 .doc/.pdf 文件，平台无处安放。需要让平台自己成为定制文档的存储方：web 上传文件、平台落盘存储、鉴权后下载，与既有两形态并存。

## What Changes

- 新增「平台上传件」文档形态：文件由平台存储（宿主 bind mount `../uploads:/data/uploads`，环境变量 `KB_UPLOAD_ROOT`），PG 新表 `customization_docs` 只存元数据（原始文件名/相对存储键/大小/类型/sha256/上传人），绝不把二进制进库。
- 存储目录按 `customizations/<project_id>/<customization_id>/<uuid>.<ext>` 分层：路径段只用数据库主键等纯整数值——同一定制号不同型号/日期是不同条目行、天然各自独立目录；条目业务字段（号/型号/日期）可编辑而文件永不搬家；客户端输入不进存储键，杜绝路径穿越。
- 文档关联三形态并存：`doc_links`（仓库路径/外链）行为一字不变，上传件是第三形态；删除单文件 = 事务删库行 + 审计 → 提交后 best-effort 删物理文件 → 定期孤儿清扫兜底。
- 两条权限脸（与台账/录入员两个既有面严格对应）：
  - 台账面 `/admin/projects/:id/customizations/:cid/docs`：admin + 项目管理员（ProjectAccessGuard），停用项目 409；
  - 录入员面 `/customizations/entries/:cid/docs`：`@Roles('admin','customizer')`，仅限 `created_by = 当前用户` 的条目，他人条目 404 同形（防枚举）。
- 上传 multipart 落盘（不用内存缓冲），单文件 ≤50MB、每条目 ≤20 个文件、后缀白名单 + 魔数抽查；下载流式响应 + `Content-Disposition: attachment`（RFC 5987 `filename*`，中文文件名不乱码）。
- web 两处文档区（台账详情卡、录入页我的条目）增加上传件列表：文件名/大小/上传人/时间 + 下载/删除（按面授予权限）。
- 部署配套：nginx `client_max_body_size`（web 前端是 nginx 反代 /api/，默认 1MB 必 413）；compose 显式白名单加 `KB_UPLOAD_ROOT`、api 服务挂 uploads 卷（worker/mcp 不挂）；服务器预创建 uploads 目录；备份范围从「PG 卷」扩为「PG 卷 + uploads 目录」。
- 新迁移 `1760000000018-CustomizationDocs`（全库第 17 个迁移文件）。

## Capabilities

### New Capabilities

- `customization-docs`: 平台上传件的存储与访问——目录与元数据模型、上传/下载/删除/列表行为、大小/数量/类型限制、两条权限面的访问控制、删除与孤儿清扫的生命周期语义、部署与备份配套。

### Modified Capabilities

- `customization-ledger`: 台账页文档区从两形态扩为三形态——详情卡「定制文档」线增加上传件列表（下载/删除按 canManage 授予）；磁贴「无文档关联」计数口径扩为 doc_links 与上传件均为空。
- `customization-entry`: 录入员文档关联能力扩展——录入页可对自己创建的条目上传/下载/删除上传件（他人条目 404 同形），表单与「我的条目」展示上传件列表。

## Impact

- **数据库**：新表 `customization_docs`（FK 到 customizations ON DELETE CASCADE，storage_key 相对键 UNIQUE）；迁移 `1760000000018`，实体登记进 `packages/db`。
- **API**：`apps/api` 新增 docs 子资源端点（台账面挂既有 customizations 控制器族 + ProjectAccessGuard；录入员面挂 customization-entry 控制器族）；multipart 处理（FileInterceptor + 磁盘存储）与流式下载响应（本项目首个非 JSON 响应形态）；审计 kind `customization` 增 `doc-upload` / `doc-delete` 事件。
- **Web**：`apps/web` 两处文档区组件化改造 + 上传/下载/删除交互；上传走 multipart。
- **部署**：`ops/docker-compose.yml`（api 挂卷 + 环境变量白名单）、`ops/nginx.conf`（client_max_body_size）；服务器运维顺序 load → migrate（0018）→ up；uploads 目录进备份清单。
- **不涉及**：worker / mcp 零改动不挂卷；`doc_links` 读写行为零变化；CSV 导入不涉上传；products/ 只读原则不变（上传目录独立于工作副本）。

```

## openspec/changes/customization-doc-upload/design.md

- Source: openspec/changes/customization-doc-upload/design.md
- Lines: 1-57
- SHA256: 72090cab83a8e9d85da4018d0f9ccac9272d32be02b3efd1c274bf5fcf931fca

```md
# Design

## Context

定制文档关联现有两形态（`customizations.doc_links` JSONB：项目相对路径 / http(s) 外链），词法校验与渲染已就绪。见 proposal.md — Why。平台已有两条权限脸先例：台账面（`/admin/projects/:id/customizations` + ProjectAccessGuard + 停用闸）与录入员面（顶层 `/customizations` + `@Roles('admin','customizer')` + `created_by` 归属）。部署形态：compose full 栈，web 为 nginx 直出并反代 `/api/`，api/worker/mcp 各自挂卷；compose 环境变量为显式白名单。

## Goals / Non-Goals

**Goals**：平台成为定制文档的存储方——上传落盘、元数据进库、流式下载、单文件删除与孤儿回收；两条权限面复用既有口径；部署配套（挂卷/环境变量/nginx 体积上限）一次到位。

**Non-Goals**（设计层面再钉一次）：不做对象存储/PG 内二进制/版本链/sha256 去重秒传；不动 `doc_links` 读写行为；CSV 导入不涉上传；worker/mcp 零改动；不做配额系统与全局文件管理页。

## Decisions

### D1 文件系统直存 + bind mount，不引入对象存储

uploads 根由 `KB_UPLOAD_ROOT` 配置（容器内 `/data/uploads`，compose 挂 `../uploads:/data/uploads`；dev 指向仓库外目录）。备选：PG BYTEA（备份膨胀、内存拷贝、vacuum 压力，否决）；MinIO（内网单机多养一套服务，否决，但 D3 的相对键设计留了迁移门）。

### D2 目录与命名：主键路径段 + 随机文件名，业务字段不进路径

`customizations/<project_id>/<customization_id>/<uuid>.<ext>`。三重理由：定制号不唯一（三元组才是唯一键）；业务字段（号/型号/日期）可编辑，进了路径编辑就要搬文件；定制号无字符集限制（中文/斜杠风险），纯整数段免疫穿越。`uuid` 用 `crypto.randomUUID()`，`ext` 取自白名单校验通过的原文件名后缀（小写化）。原始文件名 sanitize（剥路径分量、去控制字符、限长 255）后仅存库。

### D3 元数据表与 storage_key 相对键（迁移 1760000000018）

`customization_docs`：`id SERIAL PK`、`customization_id FK ON DELETE CASCADE`、`filename`、`storage_key VARCHAR(512) UNIQUE`、`size_bytes BIGINT`、`content_type`、`sha256 CHAR(64)`、`uploaded_by FK users ON DELETE SET NULL`、`created_at`。`storage_key` 存相对 uploads 根的路径——换挂载点/迁对象存储不动库。不 FK `projects`（经条目即可达，查询走 join 条目表；`customization_revisions` 的冗余 project_id 是为了绕父表直 join commits，本表无此需求）。sha256 上传时流式计算一次，用途=完整性校验与未来去重留门，不做引用计数。

### D4 上传/下载实现形态

上传 multipart：NestJS `FileInterceptor` + 磁盘存储直写 uploads 目录（`limits.fileSize` 50MB + 文件数过滤），后缀白名单 + 头部魔数抽查在 service 统一做（中文 400）。顺序：**先落盘 → 校验 → 插库行**；插库失败（停用 409/数量超限）删除已落盘文件。下载：`StreamableFile` + `Content-Disposition: attachment; filename*=UTF-8''<RFC5987>`；磁盘文件缺失 → 410 中文错误（库行在文件丢是异常态，孤儿清扫的镜像问题，不静默）。

### D5 删除顺序与孤儿清扫

单删：事务删行 + 审计（`doc-delete`）→ 提交后 best-effort `unlink` → 失败留给孤儿清扫。条目删除/CSV 场景不涉（CASCADE 删行，物理文件靠清扫）。孤儿清扫载体：**api 启动时惰性全量扫一次 + admin 手动触发端点**（轻量优先——文档量级小，不值得 worker 队列；启动扫兜住部署期积累，手动端点兜住运行期异常，不引入定时任务新概念）。扫描规则：盘上文件无对应库行 → 删除；库行无盘上文件 → 不动库（下载 410 已暴露）。

### D6 端点族与权限挂点（零新守卫概念）

台账面挂在既有 customizations 控制器（`/admin/projects/:id/customizations/:cid/docs` 的 POST/GET 列表/GET 单/DELETE），方法级 `@Roles('admin','user')` + `ProjectAccessGuard` + 既有 `assertEnabled` 停用闸。录入员面挂 customization-entry 控制器（`/customizations/entries/:cid/docs` 同四动作），`@Roles('admin','customizer')` + 既有 `created_by` 归属校验（404 同形）。审计 kind 沿用 `customization`，detail 白名单扩 `doc-upload`/`doc-delete`（`{filename, bytes, sha256 前 8}`）。

### D7 部署配套三件

① `ops/nginx.conf`：`/api/` location 加 `client_max_body_size 60m`（>50MB 单文件上限留余量），防默认 1MB 的 413；② compose：api 服务加 `../uploads:/data/uploads` 卷 + `KB_UPLOAD_ROOT` 环境变量（显式白名单），worker/mcp 不挂；③ 备份口径：uploads 目录与 PG 卷并列为平台数据（runbook/deploy 文档更新）。

## Risks / Trade-offs

- [文件是唯一副本，磁盘损坏即丢] → 服务器备份清单必须纳入 uploads（D7③，写进部署文档与 runbook）；sha256 落库可做事后完整性核对。
- [先落盘后插库的窗口期崩溃留孤儿] → 孤儿清扫（D5）兜底；窗口极短且崩溃罕见。
- [大文件上传占 api 进程] → multipart 直落盘不进内存（D4）；50MB 上限 + 每条目 20 个限制总量；单机内网场景可接受，不引入独立上传服务。
- [nginx 体积上限与后端上限不一致造成 413/400 混淆] → nginx 60m > 后端 50MB，让超限永远先撞后端的中文 400（体验一致）；文档写明两处上限联动。
- [customizer 面与台账面的文件可见性不对称] → 设计如此（录入员只看自己的），台账面照旧全员可见可下载；spec 已各自钉死。

## Migration Plan

迁移 `1760000000018-CustomizationDocs`（建表，additive，无回填无数据搬迁，down = DROP TABLE）。部署顺序照旧 load → migrate → up；服务器需**先创建** `uploads/` 目录再 up（compose 对缺失 bind mount 源会自建 root 目录，显式预建可定权限归属）。回滚：镜像回旧版 + revert 迁移即可，uploads 目录独立无耦合。

## Open Questions

（无——限制参数、白名单范围、清扫载体均已定稿；细节映射表在深度设计阶段落。）

```

## openspec/changes/customization-doc-upload/tasks.md

- Source: openspec/changes/customization-doc-upload/tasks.md
- Lines: 1-35
- SHA256: 18baf220f7e9174c423edd61f4bd4ff45b6868abf1cfc066a7be2f68c8a5b6ac

```md
# Tasks

## 1. 数据层

- [ ] 1.1 迁移 `1760000000018-CustomizationDocs`（建表 `customization_docs`：filename/storage_key UNIQUE/size_bytes/content_type/sha256/uploaded_by/created_at，FK ON DELETE CASCADE），注册进 data-source migrations 数组与 entities index；`pnpm migrate` 与 `migration:revert` 双向验证
- [ ] 1.2 shared 类型与常量：`CustomizationDocView`、上传限制常量（单文件 50MB / 每条目 20 / 白名单后缀表）、审计 detail 白名单扩 `doc-upload`/`doc-delete`

## 2. 存储服务层（apps/api）

- [ ] 2.1 doc-storage 服务：uploads 根解析（`KB_UPLOAD_ROOT`，dev 默认仓库外目录）、目录拼装（主键路径段 + randomUUID 文件名）、原始文件名 sanitize、后缀白名单 + 魔数抽查、sha256 流式计算
- [ ] 2.2 上传落库顺序实现：先落盘 → 校验（类型/大小/数量/停用）→ 插库行，任一步失败回收已落盘文件；单测覆盖顺序与回收分支
- [ ] 2.3 下载流式响应（StreamableFile + RFC 5987 attachment；磁盘缺失 410）与删除（事务删行 + 审计 → 提交后 best-effort unlink）
- [ ] 2.4 孤儿清扫：api 启动惰性全量扫 + admin 手动触发端点；盘无行删、行无盘不动库

## 3. API 端点

- [ ] 3.1 台账面四端点（POST/GET 列表/GET 单下载/DELETE `/admin/projects/:id/customizations/:cid/docs...`）：ProjectAccessGuard + 停用闸 + 审计，路由声明不与既有 `:cid` 段冲突
- [ ] 3.2 录入员面四端点（`/customizations/entries/:cid/docs...`）：`@Roles('admin','customizer')` + `created_by` 边界（404 同形）+ 停用 409 + 审计
- [ ] 3.3 service 单测：两面的成功/超限/类型拒绝/边界 404/停用 409/删除审计/清扫（照 review-routes 内存 fake 模式，参数序逐个标注）

## 4. Web（apps/web）

- [ ] 4.1 api.ts 类型与请求函数（multipart 上传、blob 下载触发保存、列表、删除）
- [ ] 4.2 台账详情卡文档区三形态改造：上传件列表（文件名/大小/上传人/时间）+ 下载 + canManage 上传/删除；磁贴「无文档关联」计数口径改 doc_links 与 docs 双空
- [ ] 4.3 录入页「我的条目」与编辑弹窗：上传件列表 + 上传/下载/删除（限自己条目）
- [ ] 4.4 web 单测（视图模型/计数口径/组件行为可测部分）

## 5. 部署配套与文档

- [ ] 5.1 `ops/docker-compose.yml`：api 挂 `../uploads:/data/uploads` + `KB_UPLOAD_ROOT` 白名单；`ops/nginx.conf`：`/api/` 加 `client_max_body_size 60m`
- [ ] 5.2 文档：`docs/kb-platform/deploy.md`（变量表 + 备份口径扩 uploads + 服务器预建目录）、`customization-ledger.md`（三形态文档区与上传件行为）、server-deploy-runbook.md（部署顺序与迁移 0018）

## 6. 端到端验证

- [ ] 6.1 全量验证：`pnpm test:unit` 全绿 + `pnpm build` + dev 栈 curl 矩阵（两面成功/404 同形/409/超限/类型）+ Playwright（上传→列表→下载→单删→磁贴计数；>1MB 文件经 8080 或等效反代路径）

```

## openspec/changes/customization-doc-upload/specs/customization-docs/spec.md

- Source: openspec/changes/customization-doc-upload/specs/customization-docs/spec.md
- Lines: 1-72
- SHA256: e6cb3aeac63cb4a3257449040a0679cb0dd39fa1f9e0025e88d11d9bf7663ad3

```md
# customization-docs — 平台上传件的存储与访问

## ADDED Requirements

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

```

## openspec/changes/customization-doc-upload/specs/customization-entry/spec.md

- Source: openspec/changes/customization-doc-upload/specs/customization-entry/spec.md
- Lines: 1-41
- SHA256: e992b9f3dd4a9b828f61ce6b088e4500f1760f522485bb11a13a1607bc24f1f1

```md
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

```

## openspec/changes/customization-doc-upload/specs/customization-ledger/spec.md

- Source: openspec/changes/customization-doc-upload/specs/customization-ledger/spec.md
- Lines: 1-27
- SHA256: 2e98d86d2e7a801c99000ee2c12a59e16e60db7dbe08f08a6d43e406e9882bf2

```md
# customization-ledger — delta

## MODIFIED Requirements

### Requirement: 台账页面与入口

web MUST 提供 `/projects/:id/customizations` 台账页：磁贴统计（总数/进行中/已发布/已关闭 + 无文档/无代码关联计数——「无文档关联」MUST 以 doc_links 与平台上传件**均为空**为判据）、搜索与状态筛选、表格与三条线详情卡（定制文档/代码关联/发布记录）。详情卡「定制文档」线 MUST 三形态并存展示：仓库相对路径（跳 /browse）、http(s) 外链（开新窗）、平台上传件（文件名/大小/上传人/时间列表，可下载）；可管理（admin/项目管理员）时 MUST 提供上传与单文件删除入口。项目详情页右栏 MUST 提供对所有可访问用户可见的入口卡。新建/编辑弹窗的**类别 MUST 为固定下拉**（简易定制 / 小定制 / 大定制，可清空）；**型号 MUST 以下拉选择该项目已登记的设备型号**（projects.models）为主，保留 allow-create 兜底存量未登记值。

#### Scenario: 全链路走查

- **WHEN** 登录后经项目详情入口卡进入台账，完成新建、添加修订、点修订跳 diff、CSV 导入、删除
- **THEN** 每步 UI 反馈与数据一致（Playwright 12 断言全过）

#### Scenario: 表单下拉形态

- **WHEN** 打开台账新建/编辑弹窗
- **THEN** 类别为三值可清空下拉（简易定制/小定制/大定制）；型号选项来自该项目登记型号，手输未登记值仍可创建（兜底不丢存量）

#### Scenario: 上传件三形态并存

- **WHEN** 某条目同时有仓库路径 ref、外链 URL 与两个平台上传件
- **THEN** 详情卡文档区三类各自渲染（路径跳浏览页 / URL 开新窗 / 上传件列出元数据并可下载），互不影响；仅 doc_links 有值时磁贴「无文档关联」计数不包含该条目

#### Scenario: 上传件管理权限

- **WHEN** 普通可访问用户（非 admin/项目管理员）查看详情卡
- **THEN** 上传件可见可下载，但上传与删除入口不出现

```
