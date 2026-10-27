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
