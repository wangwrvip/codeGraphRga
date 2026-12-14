# Tasks

## 1. 数据层

- [x] 1.1 迁移 `1760000000018-CustomizationDocs`（建表 `customization_docs`：filename/storage_key UNIQUE/size_bytes/content_type/sha256/uploaded_by/created_at，FK ON DELETE CASCADE），注册进 data-source migrations 数组与 entities index；`pnpm migrate` 与 `migration:revert` 双向验证
- [x] 1.2 shared 类型与常量：`CustomizationDocView`、上传限制常量（单文件 50MB / 每条目 20 / 白名单后缀表）、审计 detail 白名单扩 `doc-upload`/`doc-delete`

## 2. 存储服务层（apps/api）

- [x] 2.1 doc-storage 服务：uploads 根解析（`KB_UPLOAD_ROOT`，dev 默认仓库外目录）、目录拼装（主键路径段 + randomUUID 文件名）、原始文件名 sanitize、后缀白名单 + 魔数抽查、sha256 流式计算
- [x] 2.2 上传落库顺序实现：先落盘 → 校验（类型/大小/数量/停用）→ 插库行，任一步失败回收已落盘文件；单测覆盖顺序与回收分支
- [x] 2.3 下载流式响应（StreamableFile + RFC 5987 attachment；磁盘缺失 410）与删除（事务删行 + 审计 → 提交后 best-effort unlink）
- [x] 2.4 孤儿清扫：api 启动惰性全量扫 + admin 手动触发端点；盘无行删、行无盘不动库

## 3. API 端点

- [x] 3.1 台账面四端点（POST/GET 列表/GET 单下载/DELETE `/admin/projects/:id/customizations/:cid/docs...`）：ProjectAccessGuard + 停用闸 + 审计，路由声明不与既有 `:cid` 段冲突
- [x] 3.2 录入员面四端点（`/customizations/entries/:cid/docs...`）：`@Roles('admin','customizer')` + `created_by` 边界（404 同形）+ 停用 409 + 审计
- [x] 3.3 service 单测：两面的成功/超限/类型拒绝/边界 404/停用 409/删除审计/清扫（照 review-routes 内存 fake 模式，参数序逐个标注）

## 4. Web（apps/web）

- [x] 4.1 api.ts 类型与请求函数（multipart 上传、blob 下载触发保存、列表、删除）
- [x] 4.2 台账详情卡文档区三形态改造：上传件列表（文件名/大小/上传人/时间）+ 下载 + canManage 上传/删除；磁贴「无文档关联」计数口径改 doc_links 与 docs 双空
- [x] 4.3 录入页「我的条目」与编辑弹窗：上传件列表 + 上传/下载/删除（限自己条目）
- [x] 4.4 web 单测（视图模型/计数口径/组件行为可测部分）

## 5. 部署配套与文档

- [x] 5.1 `ops/docker-compose.yml`：api 挂 `../uploads:/data/uploads` + `KB_UPLOAD_ROOT` 白名单；`ops/nginx.conf`：`/api/` 加 `client_max_body_size 60m`
- [x] 5.2 文档：`docs/kb-platform/deploy.md`（变量表 + 备份口径扩 uploads + 服务器预建目录）、`customization-ledger.md`（三形态文档区与上传件行为）、server-deploy-runbook.md（部署顺序与迁移 0018）

## 6. 端到端验证

- [x] 6.1 全量验证：`pnpm test:unit` 全绿 + `pnpm build` + dev 栈 curl 矩阵（两面成功/404 同形/409/超限/类型）+ Playwright（上传→列表→下载→单删→磁贴计数；>1MB 文件经 8080 或等效反代路径）


## 构建期终审记录（2026-10-27）

- 最终全分支代码审查：0 CRITICAL / 5 NON-CRITICAL；N1（清扫 TOCTOU，删前批量重查闭竞态）/N2（precheck 入 try 即时回收）/N3（sweep 逐条容错）/N4（mimetype 截 128）已修复（commit 9087588，全量 1525 用例绿）。
- N5（接受不改）：`contentDispositionValue` 的 `encodeURIComponent` 不转义单引号，属 RFC 5987 filename* 严格语法瑕疵——值位于引号内且 CR/LF/控制字符均已转义，无注入面，主流浏览器无感；修复收益近零，接受现状。影响范围：仅下载响应头 `filename*` 扩展参数的严格合规性。
- 遗留待验：>60MiB nginx 413 边界未在本机活证（网络代理不可达、compose 无法重建）——部署文档已写明该固有边界，服务器侧部署时核验。
