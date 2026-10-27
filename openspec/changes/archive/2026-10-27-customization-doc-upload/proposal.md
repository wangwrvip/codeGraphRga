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
