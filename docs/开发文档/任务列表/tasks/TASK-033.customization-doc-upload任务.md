# TASK-033 Proposal

> 本页是历史归档的登记页；完整原文见 `../res/TASK-033/`，正文未改写。

| 属性 | 值 |
| --- | --- |
| 编号 | TASK-033 |
| 日期 | 2026-10-27 |
| 状态 | 已完成（已归档） |
| 模块 | api/web |
| 来源 | `openspec/changes/archive/2026-10-27-customization-doc-upload` |
| 证据 | `任务列表/res/TASK-033/` |

## 概要

定制文档关联目前只有两种形态：项目相对路径（指向 SVN 工作副本内的文件，跳 /browse 查看）与 http(s) 外链。文档若不在仓库里、也没有公网 URL，就没有第三条路可走——录入员和项目管理员拿到的往往是一个本地 .doc/.pdf 文件，平台无处安放。需要让平台自己成为定制文档的存储方：web 上传文件、平台落盘存储、鉴权后下载，与既有两形态并存。

## 范围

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

## 验证

原 change 已归档；验证记录见证据目录内的验收/报告文件（若有）。
