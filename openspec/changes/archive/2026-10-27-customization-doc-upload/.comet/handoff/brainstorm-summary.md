# Brainstorm Summary

- Change: customization-doc-upload
- Date: 2026-10-27
- 状态：**已确认**（2026-10-27 用户经 1c 决策点确认全部技术方案；Design Doc 落盘于 docs/superpowers/specs/2026-10-27-customization-doc-upload-design.md）

## 确认的技术方案

### 代码考古事实（已核实）

- 台账面控制器 `apps/api/src/customizations/customizations.controller.ts:16` `@Controller('admin/projects')`，方法级 `@Roles('admin','user') + ProjectAccessGuard`；service `assertWritable`（404/409）+ `requireEntry`（404）已有。
- 录入员面控制器 `apps/api/src/customization-entry/customization-entry.controller.ts:10` `@Controller('customizations')`（`mine`/`models`/`:cid` PUT 等）。
- `main.ts`：全局 `ValidationPipe({whitelist:true, transform:true})`，express-session cookie `kbsid`（sameSite=lax, httpOnly）；无全局 body limit（multipart 不走 JSON limit，零冲突）。
- `@nestjs/platform-express@^10.4.15` 是 apps/api 直接依赖（`FileInterceptor` 可用）；multer 2.0.2 为其传递依赖但**无自带 .d.ts、无 @types/multer**——需在 apps/api devDependencies 加 `@types/multer`（或本地最小接口），实现期定。
- 列表视图当前 `SELECT_ENTRY` 无 docs 信息；磁贴「无文档关联」双空口径需要每条目 docsCount ⇒ SELECT_ENTRY 增 LEFT JOIN 子查询 `docs_count`，`CustomizationView` 增 `docFiles: number`（mine 端点同改）。
- 下载/上传是本项目首个非 JSON 请求响应形态；QA SSE 先例（@Res 手动头）可参照，但下载用 `StreamableFile + @Res({passthrough:true})` 更贴合。

### 上传管道（staging + rename，两阶段落盘）

1. `FileInterceptor('file', { storage: diskStorage(→ KB_UPLOAD_ROOT/.staging/<uuid> 无扩展名), limits: { fileSize: 50MiB, files: 1 }, fileFilter: 后缀白名单 })`——fileFilter 在请求体流入前拒绝（中文 400，零磁盘写入）。
2. controller 收到 file 后调 service：读 staging 文件单遍流式计算 sha256 + 抽头部字节做魔数校验 → 事务（`SELECT ... FOR UPDATE` 锁父条目行序列化并发上传 → count ≤20 校验 → INSERT 行 + writeAudit doc-upload）→ 提交后 `rename(staging → customizations/<pid>/<cid>/<uuid>.<ext>)`。
3. 任一步失败：unlink staging（回收语义满足 spec「写库失败回收已落盘文件」——插库成功后 rename 前失败也回收，因为行会 rollback）。
   - 边界：事务提交成功但 rename 失败（磁盘满/权限）→ 行在文件丢=下载 410 暴露，孤儿清扫镜像规则兜底（行无盘不动库）。此窗口远小于「先 rename 后插库失败」的双向窗口，且方向安全（宁可 410 不孤儿误导）。

### 事务边界（深化点#3）

大文件磁盘流不进事务；事务只含 lock→count→insert→audit（毫秒级）。并发上传同条目用 `SELECT id FROM customizations WHERE id=$1 FOR UPDATE` 串行化，防两个并发请求都通过 count=19 检查后插成 21 个。

### multer 错误映射

multer `LIMIT_FILE_SIZE` 默认被 Nest 映射为 413 英文；spec 要求中文 400 ⇒ 两个上传端点挂 `@UseFilters(FileUploadExceptionFilter)`：MulterError（LIMIT_FILE_SIZE/LIMIT_FILE_COUNT）→ 400 中文（「文件超过 50MB 上限」/「一次只能上传一个文件」）。

### 孤儿清扫安全规则（深化点#4，不能误删）

- 扫描范围**仅** `KB_UPLOAD_ROOT/customizations/` 子树——staging 在 `.staging/` 不在被扫范围（在传文件对清扫不可见，无竞态）；`.staging/` 内仅清 mtime > 24h 的残留。
- 只删「regular file（lstat，跳过符号链接）且 storage_key 无对应库行」的文件；先删文件后修剪空目录；全程计数回报（scanned/deletedFiles/deletedBytes/prunedDirs）。
- 深度/数量上限保险（如最多删 1000 个文件即停并回报，防库连接抖动时误判全删）。
- 载体：api 启动后惰性异步扫一次（不阻塞 listen）+ `POST /admin/uploads/sweep`（类级 @Roles('admin')，进程内互斥标志防并发清扫）。
- 删除条目 CASCADE 只删行；物理文件由清扫回收（deferred，spec ④的「回收」即指清扫机制）。

### 魔数映射表（深化点#1）+ 白名单

白名单后缀（小写）：`doc docx xls xlsx ppt pptx pdf txt md csv zip 7z rar`。
- 二进制已知魔数：doc/xls/ppt → OLE2 `D0 CF 11 E0 A1 B1 1A E1`；docx/xlsx/pptx/zip → `50 4B 03 04`；pdf → `25 50 44 46 2D`；7z → `37 7A BC AF 27 1C`；rar → `52 61 72 21`。
- 文本类（txt/md/csv）无魔数：抽头 4KB，含 NUL 字节 → 判二进制伪装 → 400。
- 后缀与魔数不符 → 400「文件内容与扩展名不符」。

### 下载（深化点#5：fetch+blob，不用裸 <a>）

- 端点 `GET :cid/docs/:docId/download`：`fs.stat` 缺失 → 410 中文；否则 `StreamableFile(createReadStream)` + `Content-Disposition: attachment; filename="download"; filename*=UTF-8''<enc>`（RFC 5987）+ Content-Type（库里存的，缺省 application/octet-stream）+ Content-Length。
- web 用 axios `responseType:'blob'` → `URL.createObjectURL` + `a[download]` 点击 + revoke（与 CSV 模板下载同法）；410/404 走统一错误 toast（裸 `<a>` 打开新窗只能看见 JSON 错误页，体验否决）。

### 端点族（深化 D6）

- 台账面（挂 customizations.controller）：`POST/GET /admin/projects/:id/customizations/:cid/docs`、`GET .../docs/:docId/download`、`DELETE .../docs/:docId`。
- 录入员面（挂 customization-entry.controller，`entries/:cid/docs...` 同四动作，**声明在 `:cid` 参数路由之前**——import 路由同款显式保险）。
- 清扫：customizations 模块内新 `@Controller('admin/uploads')` 类级 `@Roles('admin')`。
- 视图 `CustomizationDocView`：`{id, filename, sizeBytes, contentType, uploadedByName, createdAt}`（sha256 不出 API 面）。

### 文件名 sanitize

`path.basename`（先替换 `\`）→ 去控制字符 → 去尾部点/空格（Windows）→ 空 → 400；字节长度 >255 截断保扩展名。仅存库展示，不进路径。

### Web 改动

- `api.ts`：uploadCustomizationDoc（FormData）/fetchCustomizationDocs/downloadCustomizationDoc(blob)/deleteCustomizationDoc × 两面路径参数；`CustomizationView.docFiles`。
- 台账详情卡：三形态文档区 = 既有 doc_links 区 + 新「上传件」子区（列表 + canManage 上传/单删）；磁贴双空口径改 view-model `docLinks.length===0 && docFiles===0`。
- 录入页：我的条目 el-table expand 行展示上传件 + 操作；编辑弹窗同区（EntryFormDialog 不动表单本体，弹窗加只读 docs 区）。上传用原生 input[type=file]（照 CustomizationImportDialog 先例，不引 el-upload）。

### 部署

- compose：api 挂 `../uploads:/data/uploads` + `KB_UPLOAD_ROOT=/data/uploads` 入白名单；worker/mcp 不挂。
- nginx `/api/` location 加 `client_max_body_size 60m`。>60MiB 文件被 nginx 413（任何代理上限的固有边界，部署文档写明；60m 满足 spec「不低于单文件上限」）。
- `KB_UPLOAD_ROOT` 默认值（无配置可运行）：dev 落 `os.tmpdir()/kb-uploads-dev`；清扫只扫根下 customizations/ 子树故与 tmp 邻居隔离。
- 备份口径：PG 卷 + uploads 目录（deploy.md / runbook）。

### 测试策略（深化点#6）

- `doc-storage.service.spec.ts`：**真实 tmp 目录**（mkdtempSync 在 beforeAll——describe.skipIf 收集期执行坑）；覆盖 staging→rename、魔数接受/拒绝矩阵、sanitize、清扫安全（诱饵：子树外文件、.staging 新文件、符号链接、空目录修剪、1000 上限保险）。
- `customizations-docs.service.spec.ts`：fake DataSource（review-routes 模式，$N 1 起 vs params 0 起逐处标注）+ 真实 tmp 根注入 DocStorage；覆盖顺序（插库失败回收 staging）、FOR UPDATE 序列化、count 超限、404/409、审计 detail 白名单、级联后清扫。
- web：ledger-view-model 双空口径、三形态区渲染函数、api.ts 类型。
- 端到端（任务 6.1）：dev curl 矩阵 + Playwright 上传→下载→单删→磁贴。

## 关键取舍与风险

- 【staging+rename vs 直接写最终键】staging 使魔数校验失败的坏文件从未占用最终键位、在传文件对清扫不可见（无竞态）；代价 = rename 一次。选 staging。
- 【插库后 rename 失败窗口】行在盘丢 → 下载 410 显式暴露（不静默），方向安全；发生率极低。
- 【fetch+blob vs 裸链接】选 blob：错误可 toast，与 CSV 模板下载同法。
- 【multer 类型】@types/multer devDep 或本地最小 `UploadedFile` 接口（避免 Express.Multer.File 命名空间依赖），实现期按 pnpm 解析实测定。
- 【nginx >60MiB 固有 413】写进文档，不追改。
- 【docsCount 进列表 SQL】避免磁贴口径需要 N+1 请求；JOIN 子查询聚合成本可忽略。

## 测试策略

（见上「测试策略」小节）

## Spec Patch

无——delta spec 六项需求的验收场景已覆盖本设计全部行为；staging 目录、魔数表、FOR UPDATE、错误映射均为设计层细化，不改 spec 文本。
