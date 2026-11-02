---
comet_change: customization-doc-upload
role: technical-design
canonical_spec: openspec
archived-with: 2026-10-27-customization-doc-upload
status: final
---

# 定制文档平台上传件——深度技术设计

> **后续演进说明（2026-11-02）**：本文归档于 2026-10-27，是当时的设计快照。此后新增的
> 文件夹批量导入前端分批/进度、子目录保留、后缀白名单环境变量化（`KB_DOC_EXT_WHITELIST`）、
> 包根 `filetypes.txt` 追加白名单、CSV 的 GBK/`YYYYMMDD` 兼容等，**以
> [`docs/comet/specs/customization-doc-batch-import/spec.md`](../../comet/specs/customization-doc-batch-import/spec.md)
> 与 [`docs/kb-platform/customization-ledger.md`](../../kb-platform/customization-ledger.md) 为准**；
> 本文未再改写历史结论。

- 上游事实源：`openspec/changes/customization-doc-upload/`（proposal / design D1–D7 / 三份 delta spec / tasks）
- 本文是对 open 阶段高层决策 D1–D7 的**深度技术细化**，不重复需求文本；需求口径以 delta spec 为准。

## 0. 代码考古事实（设计输入，已逐项核实）

| 事实 | 位置 | 设计含义 |
|---|---|---|
| 台账面控制器 `@Controller('admin/projects')`，方法级 `@Roles('admin','user') + ProjectAccessGuard`；service 已有 `assertWritable`（404/409）/`requireEntry`（404） | `apps/api/src/customizations/customizations.controller.ts:16`、`customizations.service.ts:467,477` | docs 四动作直接挂此控制器，闸门复用 |
| 录入员面控制器 `@Controller('customizations')`（`mine`/`models`/`:cid` PUT） | `apps/api/src/customization-entry/customization-entry.controller.ts:10` | `entries/:cid/docs...` 挂这里，**声明在 `:cid` 参数路由之前** |
| 全局 `ValidationPipe({whitelist:true, transform:true})`；express-session `kbsid`（sameSite=lax, httpOnly）；无全局 body limit | `apps/api/src/main.ts` | multipart 不走 JSON limit，与全局管道零冲突；同源 cookie 对上传/下载自动携带 |
| `@nestjs/platform-express@^10.4.15` 是 apps/api 直接依赖；multer 2.0.2 为其传递依赖、**无自带类型、无 @types/multer** | `apps/api/package.json`、lockfile | `FileInterceptor` 开箱可用；类型需 devDep `@types/multer` 或本地最小接口（实现期按 pnpm 解析实测定） |
| 列表 SQL `SELECT_ENTRY` 无 docs 信息；`CustomizationView` 经 `groupViews` 组装 | `customizations.service.ts` | 磁贴双空口径需每条目 docsCount ⇒ JOIN 子查询（§5） |
| 首个非 JSON 请求/响应形态；QA SSE 先例（@Res 手动头 + flush 守卫） | `apps/api/src/qa/qa.controller.ts` | 下载用 `StreamableFile + @Res({passthrough:true})`，比裸 @Res 更贴合（框架仍处理异常） |
| nginx `/api/` location 无 `client_max_body_size`（默认 1MB） | `ops/nginx.conf` | 必须 60m（D7①） |
| compose 显式环境变量白名单（无 env_file），api/worker/mcp 各自挂卷 | `ops/docker-compose.yml` | `KB_UPLOAD_ROOT` 必须显式加入；仅 api 挂 uploads |

## 1. 存储层（doc-storage 服务）

新服务 `apps/api/src/customizations/doc-storage.service.ts`（`@Injectable`，无 DB 依赖，纯 FS 职责，可独立注入真实 tmp 目录测试）。

### 1.1 uploads 根与目录布局

```
KB_UPLOAD_ROOT/                      ← 环境变量，容器内 /data/uploads；dev 默认 os.tmpdir()/kb-uploads-dev
├── .staging/<uuid>                  ← 上传暂存（无扩展名），不进库
└── customizations/<project_id>/<customization_id>/<uuid>.<ext>   ← 最终键 = storage_key
```

- 路径段全部服务端生成（整数主键 + randomUUID + 白名单后缀小写化），客户端输入不进路径（spec ①）。
- `storage_key` 存相对根的 POSIX 路径（`customizations/3/42/1f9c….docx`），VARCHAR(512) UNIQUE。

### 1.2 原始文件名 sanitize（仅存库展示）

`String(filename)` → 替换 `\` 为 `/` 后取 `path.basename`（剥路径分量）→ 去控制字符（`[\x00-\x1f\x7f]`）→ 去尾部点与空格（Windows 习惯）→ 为空 → 400「文件名无效」；字节长 >255 截断且保留扩展名。Unicode（中文）原样保留。

## 2. 上传管道（staging + rename 两阶段落盘）

```
multipart POST
 │ ① FileInterceptor('file', {
 │     storage: diskStorage destination=KB_UPLOAD_ROOT/.staging, filename=randomUUID(),
 │     limits: { fileSize: 50MiB, files: 1 },
 │     fileFilter: 后缀白名单（小写比较）不命中 → BadRequestException 中文  ← 请求体流入前，零磁盘写入
 │   })
 ▼ ② service.upload(...)：单遍流式读 staging 文件
 │     stream → crypto.createHash('sha256')，同时截取头 16 字节做魔数校验（§3）
 │     魔数不符 → unlink staging + 400「文件内容与扩展名不符」（零残留）
 ▼ ③ 事务（毫秒级；大文件磁盘流不进事务）
 │     SELECT id FROM customizations WHERE id=$1 FOR UPDATE      ← 并发上传同条目串行化
 │     SELECT count(*) FROM customization_docs WHERE customization_id=$1  → >20 则 400（事务内判定）
 │     INSERT customization_docs (...storage_key=最终键...)
 │     writeAudit(kind='customization', detail={action:'doc-upload', via?, filename, bytes, sha256:前8, actor})
 ▼ ④ 提交成功后 fs.rename(.staging/<uuid> → customizations/<pid>/<cid>/<uuid>.<ext>)   ← 同文件系统，原子
      任一步失败（含 ③ 回滚）→ unlink staging（回收）
```

### 2.1 关键裁决与理由

- **staging 而非直写最终键**：(a) 在传文件在 `.staging/`，对孤儿清扫不可见（清扫只扫 `customizations/` 子树）——消除「清扫删掉在传文件」竞态；(b) 魔数失败的坏文件从未占用最终键位；(c) rename 同根下原子。
- **插库成功但 rename 失败**（磁盘满/权限）：行在盘丢 → 下载 410 显式暴露（不静默），镜像规则（行无盘不动库）兜底。该窗口远窄于「先 rename 后插库失败」且方向安全（宁可 410，不产生键位被污染的孤儿）。
- **FOR UPDATE 序列化**：两个并发请求都读到 count=19 后各插一行 → 21 个，绕过 20 上限。锁父条目行把并发上传压成串行，成本一次主键行锁。
- **审计 detail**：`{action:'doc-upload', via?:'entry', filename, bytes, sha256:前8, actor}`（录入员面带 `via:'entry'`，照 `createAs` 先例）。
- **multer 错误映射**：multer `LIMIT_FILE_SIZE` 默认被 Nest 映射为 413 英文；spec 要求中文 400 ⇒ 两上传端点挂 `@UseFilters(FileUploadExceptionFilter)`：`MulterError` 的 `LIMIT_FILE_SIZE` → 400「单个文件不能超过 50MB」、`LIMIT_FILE_COUNT` → 400「一次只能上传一个文件」；其余异常透传。

## 3. 魔数映射表与类型白名单

白名单后缀（小写化后比较）：`doc docx xls xlsx ppt pptx pdf txt md csv zip 7z rar`。

| 后缀组 | 头部魔数（hex） |
|---|---|
| doc / xls / ppt（OLE2） | `D0 CF 11 E0 A1 B1 1A E1` |
| docx / xlsx / pptx / zip（OOXML=zip 容器） | `50 4B 03 04` |
| pdf | `25 50 44 46 2D` |
| 7z | `37 7A BC AF 27 1C` |
| rar | `52 61 72 21` |
| txt / md / csv（文本类无魔数） | 头 4KB 含 `0x00` → 判二进制伪装 → 400 |

规则：后缀白名单在 fileFilter 先拒（中文 400「不支持的文件类型，仅允许办公文档与常用归档格式」）；魔数在 service 校验（文件已落 staging 后），不符 → 回收 + 400「文件内容与扩展名不符」。OOXML 与 zip 共享容器魔数，不做内部结构区分（后缀已白名单化，风险可接受）。

## 4. 下载与删除

### 4.1 下载 `GET :cid/docs/:docId/download`

- 校验 doc 行归属条目与面权限 → `fs.stat` 绝对路径：缺失 → `HttpException(410, '文件已不在服务器上（可能已被清理），请联系管理员核对')`。
- 命中 → `@Res({passthrough:true})` 设置：
  - `Content-Type: content_type ?? 'application/octet-stream'`
  - `Content-Disposition: attachment; filename="download"; filename*=UTF-8''<encodeURIComponent(filename)>`（RFC 5987，中文不乱码；ASCII 段兜底旧客户端）
  - `Content-Length: size_bytes`
- 返回 `new StreamableFile(createReadStream(abs))`。nginx 对下载缓冲无害，不需要 `X-Accel-Buffering`（那是 SSE 的需求）。

### 4.2 单删 `DELETE :cid/docs/:docId`

事务：校验归属 → DELETE 行 RETURNING（无行 → 404「文档不存在」）→ `writeAudit(action:'doc-delete', filename, bytes, actor)` → 提交后 best-effort `fs.unlink`（失败仅 log，响应仍 204）。物理文件残留由孤儿清扫回收（spec ④）。

条目删除：DB CASCADE 删行（既有 remove 事务不动），物理文件靠清扫——**deferred 回收是定稿语义**，不为它改 remove。

## 5. 列表视图与磁贴双空口径

- `SELECT_ENTRY` 增左连接：`LEFT JOIN (SELECT customization_id, count(*)::int AS n FROM customization_docs GROUP BY 1) dc ON dc.customization_id = c.id`，投影 `coalesce(dc.n,0) AS docs_count`；`CustomizationView` 增 `docFiles: number`；`/customizations/mine` 同改。磁贴口径在 web view-model：`docLinks.length===0 && docFiles===0`——零额外请求，无 N+1。
- 上传件明细列表按需拉取：台账详情卡选中条目时、录入页 expand 展开时 `GET :cid/docs`（join users 取 `uploadedByName`）。
- `CustomizationDocView = { id, filename, sizeBytes, contentType, uploadedByName: string | null, createdAt: string }`——sha256 不出 API 面。

## 6. 端点族与权限挂点（D6 细化）

| 面 | 路由 | 守卫 | 闸 |
|---|---|---|---|
| 台账 | `POST /admin/projects/:id/customizations/:cid/docs`（multipart） | `@Roles('admin','user') + ProjectAccessGuard + FileUploadExceptionFilter` | 写四闸：`assertWritable`（404/409）+ FOR UPDATE + count |
| 台账 | `GET .../:cid/docs` / `GET .../:cid/docs/:docId/download` / `DELETE .../:cid/docs/:docId` | 同上（GET 不闸停用） | `requireEntry` + 归属校验 |
| 录入员 | `POST /customizations/entries/:cid/docs` 等四动作 | `@Roles('admin','customizer')` | `created_by=当前用户` 否则 404 同形「定制条目不存在」；停用 409；**路由声明在 `:cid` 参数路由之前**（import 同款保险） |
| 运维 | `POST /admin/uploads/sweep` | 类级 `@Roles('admin')` | 进程内互斥标志 |

## 7. 孤儿清扫（安全五道闸）

扫描算法（`doc-storage.service.ts` 的 `sweep()`，service 层供 DB 行集合）：

1. **范围**：仅递归遍历 `KB_UPLOAD_ROOT/customizations/` 子树——`.staging/` 与根外内容不在范围（在传文件天然不可见）。
2. **判定**：`lstat` 非 regular file 一律跳过（符号链接不跟随、不删）；regular file 的相对路径 ∉ 库中 storage_key 集合 → 删除。
3. **顺序**：先收集再删除，删文件后自底向上修剪空目录。
4. **保险丝**：单次删除满 1000 个文件立即停止并回报（防 DB 连接抖动读到空集合误判全删）。
5. **互斥**：进程内标志，清扫中重复触发（启动扫撞手动端点）直接返回 running 状态。
6. `.staging/` 附带清理：仅删 mtime > 24h 的残留（在传文件最大 50MB/内网，24h 绰绰有余）。

回报 `SweepReport = { scannedFiles, deletedFiles, deletedBytes, prunedDirs, stoppedEarly?: boolean, stagingCleaned }`，写审计 `kind='customization'`？——否，清扫是平台运维动作：写 `kind='project-admin'` 不合适（无项目归属）→ **不写审计，回报即结果**（admin 手动触发能看到全量；启动扫 log 一行）。库行无盘上文件：**不动库**（下载 410 已暴露，spec 镜像规则）。

载体：`main.ts` 不动——在 `CustomizationsModule` 的 `onModuleInit`/`onApplicationBootstrap` 里 `void sweep().catch(log)` 惰性触发（不阻塞 listen），+ admin 手动端点。

## 8. 数据层（迁移 1760000000018）

```sql
CREATE TABLE customization_docs (
  id SERIAL PRIMARY KEY,
  customization_id INTEGER NOT NULL REFERENCES customizations(id) ON DELETE CASCADE,
  filename VARCHAR(255) NOT NULL CHECK (filename <> ''),
  storage_key VARCHAR(512) NOT NULL UNIQUE,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  content_type VARCHAR(128),
  sha256 CHAR(64) NOT NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_customization_docs_entry ON customization_docs(customization_id);
```

- 不 FK projects（经条目可达；无绕父表 join 需求——与 `customization_revisions` 的冗余 project_id 场景不同）。
- entity `packages/db/src/entities/customization-doc.entity.ts` 照 house 风格（snake_case 显式声明，元数据登记，service 走原生 SQL）；注册 migrations 数组与 entities index；down = DROP TABLE。
- shared：`CustomizationDocView`、常量 `DOC_MAX_FILE_BYTES=50*1024*1024`、`DOCS_PER_ENTRY=20`、`DOC_EXT_WHITELIST`、魔数表。

## 9. Web

### 9.1 api.ts

`uploadCustomizationDoc(face, cid, file)`（FormData，两面路径前缀不同）、`fetchCustomizationDocs(face, cid)`、`downloadCustomizationDoc(face, cid, docId)`（`responseType:'blob'`）、`deleteCustomizationDoc(face, cid, docId)`；`CustomizationView.docFiles: number`、`MyCustomizationView` 继承自动获得。

### 9.2 下载交互（fetch+blob，非裸链接）

axios blob → `URL.createObjectURL(blob)` → `a[download=<filename>]` 点击 → `revokeObjectURL`。与 CSV 模板下载同法；410/404 走 axios 拦截器统一中文 toast（裸 `<a>`/`window.open` 在错误态只能展示 JSON 错误页，否决）。

### 9.3 台账详情卡（CustomizationLedgerView）

「定制文档」线改三形态：既有 doc_links 区不动 + 下方「平台上传件」子区（文件名/大小/上传人/时间 + 下载；canManage 加「上传文件」（原生 input[type=file]）与每行删除（ElMessageBox.confirm））。选中条目时拉 `GET docs`。磁贴双空口径改 view-model（§5）。

### 9.4 录入页（CustomizationEntryView + EntryFormDialog）

「我的条目」表格加 expand 列：展开行拉 docs 列表 + 上传/下载/删除（表单弹窗本体不动，编辑弹窗加同款只读+操作 docs 区）。

## 10. 部署配套（D7 细化）

- `ops/docker-compose.yml`：api 服务加 `../uploads:/data/uploads` 卷 + `KB_UPLOAD_ROOT=${KB_UPLOAD_ROOT:-/data/uploads}` 入显式白名单；worker/mcp 不挂。
- `ops/nginx.conf`：`location /api/` 加 `client_max_body_size 60m`。>60MiB 请求被 nginx 413（HTML 英文页）——任何代理上限的固有边界，deploy.md 写明「两处上限联动：50MB 后端语义上限 / 60m 代理硬顶」。
- 服务器预创建 `uploads/` 目录（定权限归属）后 load → migrate（0018）→ up；备份清单 = PG 卷 + uploads 目录。
- 文档：deploy.md（变量表 + 备份 + 预建目录 + 上限联动）、customization-ledger.md（三形态文档区）、server-deploy-runbook.md（0018 顺序）。

## 11. 测试策略

**文件系统不做内存 fake**——OS 语义（rename 原子性、符号链接、目录修剪）正是要测的对象：

| 层 | 方式 | 覆盖 |
|---|---|---|
| `doc-storage.service.spec.ts` | **真实 tmp 目录**（`mkdtempSync` 放 `beforeAll`——describe.skipIf 收集期执行坑） | staging→rename 全流程；魔数接受/拒绝矩阵（每组后缀 + 伪装 .txt 二进制）；sanitize（路径剥离/控制字符/尾部点/超长截断）；清扫五道闸（子树外诱饵不删、staging 新文件不删、符号链接跳过、空目录修剪、1000 保险丝、24h staging 清理） |
| `customizations-docs.service.spec.ts` | fake DataSource（review-routes 模式，`$N` 1 起 vs params 0 起逐处标注）+ 真实 tmp 根注入 DocStorage | 两面成功上传（审计 detail 白名单严格相等）；插库失败回收 staging（停用 409/count 21）；FOR UPDATE SQL 路由；404 同形；下载 410/正常头；删除审计与 best-effort unlink 失败路径 |
| web 单测 | view-model 纯函数 | 双空磁贴口径；三形态区渲染分类；bytes 格式化 |
| 端到端（任务 6.1） | dev 栈 + Playwright | 上传→列表→下载（中文文件名）→单删→磁贴计数；>1MB 经反代路径；curl 矩阵（两面 × 成功/404/409/超限/类型/魔数不符） |

## 12. 风险与边界登记

- [插库后 rename 失败窗口] 410 显式暴露 + 镜像规则不动库；发生率极低。
- [multer 类型] @types/multer devDep 或本地最小 `UploadedFile` 接口，实现期按 pnpm 解析实测定（不计入设计风险）。
- [nginx >60MiB 固有 413] 文档写明，不追改。
- [dev 默认根在 tmpdir] 清扫只扫 customizations/ 子树，与 tmp 邻居隔离；dev 数据非生产语义，可接受。
- [同号多变体/业务字段编辑] 纯主键路径段天然满足（spec ①两场景由目录布局直接保证）。
- [worker/mcp 不挂卷] 定稿；上传件是台账域数据，同步管道无感。
