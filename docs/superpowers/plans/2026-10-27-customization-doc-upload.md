---
change: customization-doc-upload
design-doc: docs/superpowers/specs/2026-10-27-customization-doc-upload-design.md
base-ref: 289ab64cd115a6d7427c68895b97f9952a1749bc
archived-with: 2026-10-27-customization-doc-upload
---

# 定制文档平台上传件（customization-doc-upload）实施计划

> **For agentic workers:** 本计划是**前瞻计划**（实现尚未开始）。REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本计划在 Comet Classic 的 Build 阶段执行（active change = `customization-doc-upload`，见 `.comet/current-change.json`）；阶段守卫放行普通实现写入。

**Goal:** 定制台账新增平台托管的文档上传件：两面（台账 `/admin/projects/:id/customizations/:cid/docs`、录入员 `/customizations/entries/:cid/docs`）可上传（单文件 ≤50MB、类型白名单、每条目 ≤20 个）、列表、流式下载（中文文件名不乱码）、单删；文件落 uploads 根（`KB_UPLOAD_ROOT`）按 `customizations/<project_id>/<customization_id>/<uuid>.<ext>` 分层，孤儿清扫兜底回收。

**Architecture:** 四层增量：数据层（迁移 `1760000000018` 建 `customization_docs` 元数据表，绝不存二进制）→ 存储服务层（新 `DocStorageService` 纯 FS 职责：staging+rename 两阶段落盘、魔数校验、清扫；`CustomizationsService` 增 docs 方法族承载闸门/事务/审计）→ Web 层（fetch+blob 下载、台账详情卡三形态、录入页 expand）→ 部署配套（compose 挂 uploads 卷 + `KB_UPLOAD_ROOT` 白名单、nginx `client_max_body_size 60m`）。

**Tech Stack:** NestJS + `@nestjs/platform-express` FileInterceptor（multer 2.0.2 为传递依赖、无自带类型——见 Task 7 的本地声明裁决）、TypeORM 原生 SQL 迁移、Vue3 + Element Plus 2.9、Vitest（**文件系统测试用真实 tmp 目录，不做内存 fake**）、curl + Playwright chromium-1187（E2E，脚本放 `/tmp/kb-e2e`，同 customization-ledger/customization-entry 惯例）。

**Spec:** `docs/superpowers/specs/2026-10-27-customization-doc-upload-design.md`（深度技术设计——本文的裁决依据，执行者动手前先通读；下文简称 Design Doc）。需求口径以 `openspec/changes/customization-doc-upload/specs/{customization-docs,customization-entry,customization-ledger}/spec.md` 三份 delta spec 为准。

## 与 tasks.md 六组十六项的对应

| tasks.md 项 | 本计划 Task |
|---|---|
| 1.1 迁移 + entity + 注册（migrate/revert 双向） | Task 1 |
| 1.2 shared 类型常量 + 审计白名单扩 | Task 2 |
| 2.1 doc-storage 服务 | Task 3 |
| 2.2 上传落库顺序 + 回收（含 Design §5 docsCount 进列表 SQL——tasks.md 4.2 磁贴口径的 API 侧半件） | Task 4 |
| 2.3 下载流式 + 删除 | Task 5 |
| 2.4 孤儿清扫 | Task 6 |
| 3.1 台账面四端点 | Task 7 |
| 3.2 录入员面四端点 | Task 8 |
| 3.3 service 单测矩阵 | Task 4/5 建立、Task 9 补全 |
| 4.1 web api.ts | Task 10 |
| 4.2 台账详情卡三形态 + 磁贴双空 | Task 11 |
| 4.3 录入页与编辑弹窗 | Task 12 |
| 4.4 web 单测 | Task 13 |
| 5.1 compose + nginx | Task 14 |
| 5.2 三份文档 | Task 15 |
| 6.1 全量验证 | Task 16 |

## 复用前例（上一 change customization-entry，已归档）

执行者应先读这些文件再动手：

- **计划模板**：`docs/superpowers/plans/2026-10-26-customization-entry.md`（任务结构、验证命令写法、E2E 惯例）。
- **API 模块**：`apps/api/src/customizations/`（controller/service/dto/module 四件套、`assertWritable`/`requireEntry` 私有闸门、`createAs` + 审计 `via:'entry'` 先例——docs 的两面模式直接照它）；`apps/api/src/customization-entry/`（顶层控制器、薄委托模式）。
- **fake DataSource 单测**：`apps/api/src/notifications/review-routes.service.spec.ts` 与 `apps/api/src/customizations/customizations.service.spec.ts`（路由键取服务实际 SQL 原文、`$N` 参数序标注、审计断言写法）。
- **Web**：`apps/web/src/views/ledger-view-model.ts`（纯函数 + 同名 spec 范式）、`apps/web/src/components/CustomizationImportDialog.vue:126-134`（blob→objectURL→`a[download]` 下载先例，docs 下载同法）。
- **部署**：`ops/docker-compose.yml`（`&appenv` 锚点即显式环境白名单）、`ops/nginx.conf`（location 块注释惯例）。

## Global Constraints

- 产物语言 zh-CN；面向用户的错误/提示文案一律中文。本 change 已核定的关键文案（逐字使用，Design Doc 与 delta spec 未逐字钉死的由本计划钉定）：
  - 类型白名单拒绝：`不支持的文件类型，仅允许办公文档与常用归档格式`
  - 魔数不符：`文件内容与扩展名不符`
  - 文件名清洗失败：`文件名无效`
  - 超限（multer 映射）：`单个文件不能超过 50MB` / `一次只能上传一个文件`
  - 条目配额（计划钉定）：`每条定制最多上传 20 个文档`
  - 空文件（计划钉定）：`不能上传空文件`
  - rename 失败（计划钉定）：`文件保存失败，请稍后重试或联系管理员`
  - 文档行不存在：`文档不存在`
  - 条目边界（复用既有）：`定制条目不存在`（404 同形防枚举）
  - 停用 409（复用既有）：`项目已停用，无法维护定制台账；请先恢复`
  - 磁盘缺失 410：`文件已不在服务器上（可能已被清理），请联系管理员核对`
- 迁移编号固定 `1760000000018`（紧接 `CustomizationEntry1760000000017`，`packages/db/src/data-source.ts` 数组尾部追加）；down = `DROP TABLE customization_docs`，双向可逆。
- 表结构逐字用 Design Doc §8 的 SQL：`storage_key VARCHAR(512) NOT NULL UNIQUE` 存相对 uploads 根的 POSIX 路径；**不 FK projects**（经条目可达）；`size_bytes BIGINT CHECK (size_bytes > 0)`（注意 pg 原生查询 BIGINT 回字符串，读侧 `Number()` 归一）。
- 存储路径段全部服务端生成（整数主键 + `randomUUID()` + 白名单后缀**小写化**），客户端输入绝不进路径任何一段；目录 `customizations/<project_id>/<customization_id>/<uuid>.<ext>`；staging 暂存 `.staging/<uuid>`（无扩展名）。
- 上传顺序（Design §2，逐条落实）：multipart → FileInterceptor（diskStorage 到 `.staging/`、limits 50MiB/1 文件、fileFilter 白名单在请求体流入前拒绝）→ service 单遍流式 sha256 + 头 16 字节魔数 → 事务（FOR UPDATE OF c 闸门 + count + INSERT + writeAudit）→ 提交后 `fs.rename` 到最终键；**任一步失败（含事务回滚）一律 unlink staging 零残留**；插库成功但 rename 失败 → 行留库（下载 410 显式暴露）、回收 staging、抛 500。
- 魔数表与白名单（Design §3）：白名单 13 后缀 `doc docx xls xlsx ppt pptx pdf txt md csv zip 7z rar`（小写比较）；OOXML 与 zip 共享 `50 4B 03 04`；文本类（txt/md/csv）无魔数，以「头 4KB 含 `0x00` 判二进制伪装」替代。
- 审计复用 kind `'customization'`（**不加新 kind**），detail 白名单扩两个 action：`doc-upload` = `{action, via?, filename, bytes, sha256:前8, actor}`（录入员面带 `via:'entry'`，台账面不写 `via` 键）；`doc-delete` = `{action, via?, filename, bytes, actor}`；`writeAudit` 在 `packages/kb-core/src/audit.ts`。**孤儿清扫不写审计**（平台运维动作，回报即结果）。
- 孤儿清扫五道闸（Design §7）：仅扫 `customizations/` 子树；`lstat` 非 regular file 一律跳过（符号链接不跟随不删）；先收集后删除 + 自底向上修剪空目录（`customizations/` 本身保留）；单次删除满 **1000** 个即停（`stoppedEarly`，防 DB 抖动误判全删）；进程内互斥标志（重复触发回 running）。`.staging/` 附带清理仅删 mtime > **24h** 的残留。行无盘不动库。
- 下载：`@Res({passthrough:true})` 手动头 + `StreamableFile`；`Content-Disposition: attachment; filename="download"; filename*=UTF-8''<encodeURIComponent(filename)>`（RFC 5987）；磁盘缺失 410 不回空文件。
- `KB_UPLOAD_ROOT`：容器 `/data/uploads`（compose 插值 `${KB_UPLOAD_ROOT:-/data/uploads}`）；dev 默认 `os.tmpdir()/kb-uploads-dev`。**仅 api 挂 uploads 卷；worker/mcp 不挂**。nginx `/api/` 加 `client_max_body_size 60m`（50MB 后端语义上限 / 60m 代理硬顶两处联动，写进 deploy.md）。
- 每条目上传件上限 20、单文件 50MiB：常量进 `@kb/shared`（`DOCS_PER_ENTRY` / `DOC_MAX_FILE_BYTES`），api 与 web 同源使用。
- `products/` 数据区只读原则不变：本 change 不触碰工作副本。
- 每条提交信息末尾附：`Co-Authored-By: Claude Code <noreply@anthropic.com>`（下文 commit 步骤用两个 `-m` 实现）。
- 基准 `base-ref: 289ab64cd115a6d7427c68895b97f9952a1749bc`；本文引用的行号与符号均按该基准核对过（当前分支 `tweak/20261027/customization-select-fields` 之上只差 Comet 状态文件与新 design doc，代码文件与基准一致）。

## 执行须知（每个 Task 动手前必读）

1. **node 环境**：本机系统 node v18 会 `node:sqlite` 崩，所有命令前置：
   ```bash
   export PATH="$HOME/.nvm/versions/node/v24.18.0/bin:/usr/local/bin:$PATH"
   ```
2. **dev api 端口**：`KB_API_PORT=3120`（3120 被占时查 `.env`）；PG/Redis 先起：`pnpm dev:pg`。
3. **单测 fake DataSource 的参数序坑**：SQL 里 `$N` 占位符从 **1** 起，`params` 数组下标从 **0** 起——每条 fake 路由的参数映射必须逐处标注（如 `$1=cid(params[0])、$2=projectId(params[1])`），写错会静默匹配到错列。
4. **vitest describe.skipIf 坑**：describe 体在收集期也会执行，`mkdtempSync` 必须放 `beforeAll`，绝不放 describe 体。
5. **文件系统测试**：一律真实 tmp 目录（`mkdtempSync` + `afterAll rmSync`）——rename 原子性、符号链接、目录修剪正是被测对象，不做内存 fake。
6. 验证命令统一在仓库根执行；单测过滤用 `pnpm test:unit -- <name>`（vitest 文件名过滤）。

---

## 第 1 组：数据层

### Task 1: 迁移 1760000000018 + entity + 注册

**Files:**
- Create: `packages/db/src/migrations/1760000000018-CustomizationDocs.ts`
- Create: `packages/db/src/entities/customization-doc.entity.ts`
- Modify: `packages/db/src/data-source.ts`（import 段 + `migrations` 数组尾部，L4-22）
- Modify: `packages/db/src/entities/index.ts`（import + `entities` 数组，插在 `CustomizationRevisionEntity` 之后）

**Interfaces:**
- Consumes: 迁移模板 `packages/db/src/migrations/1760000000017-CustomizationEntry.ts`（class 命名 `<Name><Timestamp> implements MigrationInterface`、up/down 原生 SQL、头注释块）；entity 风格 = `customization.entity.ts` 的元数据锚点（service 走原生 SQL）。
- Produces: 表 `customization_docs`（列见下）；迁移类 `CustomizationDocs1760000000018`；entity `CustomizationDocEntity`。Task 4/5 的 INSERT/SELECT/DELETE、Task 9 的 fake、Task 15 的 runbook 均依赖。

- [x] **Step 1.1: 写迁移**（SQL 逐字取自 Design Doc §8）

```ts
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 定制文档平台上传件（customization-docs）：表只存元数据，文件二进制在 uploads 根
 *  （apps/api doc-storage.service，KB_UPLOAD_ROOT）。存储键 = 相对 uploads 根的 POSIX 路径
 *  `customizations/<project_id>/<customization_id>/<uuid>.<ext>`，路径段全部服务端生成。
 *  不 FK projects（经条目可达；与 customization_revisions 的冗余 project_id 场景不同——design §8）。
 *  ON DELETE CASCADE：删条目级联删行；物理文件由孤儿清扫回收（deferred 是定稿语义）。 */
export class CustomizationDocs1760000000018 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE customization_docs (
  id SERIAL PRIMARY KEY,
  customization_id INTEGER NOT NULL REFERENCES customizations(id) ON DELETE CASCADE,
  filename VARCHAR(255) NOT NULL CHECK (filename <> ''),
  storage_key VARCHAR(512) NOT NULL UNIQUE,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  content_type VARCHAR(128),
  sha256 CHAR(64) NOT NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`);
    await q.query(`CREATE INDEX ix_customization_docs_entry ON customization_docs(customization_id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE customization_docs`);
  }
}
```

- [x] **Step 1.2: 注册迁移**

`data-source.ts`：import 段尾部（`CustomizationEntry1760000000017` 之后）加

```ts
import { CustomizationDocs1760000000018 } from './migrations/1760000000018-CustomizationDocs';
```

`migrations` 数组（L22，单行）末尾追加 `CustomizationDocs1760000000018`。

- [x] **Step 1.3: entity（元数据登记）**

```ts
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 定制文档平台上传件（customization-docs）：表只存元数据，文件在 uploads 根（doc-storage.service）。
 *  service 走原生 SQL（同 customizations），entity 是元数据登记（synchronize 逃生门与 repository 化锚点）。
 *  size_bytes 是 BIGINT：TypeORM/pg 惯例映射 string，service 读侧 Number() 归一。 */
@Entity('customization_docs')
@Index('ux_customization_docs_storage_key', ['storageKey'], { unique: true })
export class CustomizationDocEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'customization_id', type: 'int' }) customizationId!: number;
  @Column({ type: 'varchar', length: 255 }) filename!: string;
  @Column({ name: 'storage_key', type: 'varchar', length: 512, unique: true }) storageKey!: string;
  @Column({ name: 'size_bytes', type: 'bigint' }) sizeBytes!: string;
  @Column({ name: 'content_type', type: 'varchar', length: 128, nullable: true }) contentType!: string | null;
  @Column({ type: 'varchar', length: 64 }) sha256!: string;
  @Column({ name: 'uploaded_by', type: 'int', nullable: true }) uploadedBy!: number | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
```

`entities/index.ts`：import `CustomizationDocEntity`，数组里插在 `CustomizationRevisionEntity` 之后。

- [x] **Step 1.4: 双向验证（前置 nvm v24 PATH 与 `pnpm dev:pg`，PG 已起则跳过）**

Run: `pnpm migrate`
Expected: 输出含 `CustomizationDocs1760000000018` 执行成功、无 pending。

Run: `docker compose --env-file .env -f ops/docker-compose.yml exec -T postgres psql -U kb -d kb -c '\d customization_docs'`
Expected: 列/唯一索引 `ux...storage_key`/`ix_customization_docs_entry` 齐全（PG 用户名/库名与 `.env` 不同时按 `.env` 换）。

Run: `pnpm --filter @kb/db migration:revert && pnpm migrate`
Expected: revert 显示 0018 回滚，再跑重挂——双向可逆。

Run: `pnpm build`
Expected: 全仓类型通过。

- [x] **Step 1.5: Commit**

```bash
git add packages/db/src/migrations/1760000000018-CustomizationDocs.ts packages/db/src/entities/customization-doc.entity.ts packages/db/src/entities/index.ts packages/db/src/data-source.ts
git commit -m "feat(db): 迁移 1760000000018——customization_docs 上传件元数据表（storage_key 唯一，文件不进库）" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 2: shared 常量与类型 + 审计白名单注释

**Files:**
- Modify: `packages/shared/src/customizations.ts`（追加常量与视图类型）
- Modify: `packages/kb-core/src/audit.ts`（`AuditKind` 的 `'customization'` 注释块扩 doc-upload/doc-delete——纯注释，kind 不新增）

**Interfaces:**
- Produces（后续 Task 的唯一事实源，名字逐字）:
  - `DOC_MAX_FILE_BYTES = 50 * 1024 * 1024`、`DOCS_PER_ENTRY = 20`
  - `DOC_EXT_WHITELIST`（13 后缀 readonly）、`DOC_MAGIC_BYTES`（后缀→魔数）、`DOC_TEXT_EXTS`（`['txt','md','csv']`）
  - `CustomizationDocView = { id: number; filename: string; sizeBytes: number; contentType: string | null; uploadedByName: string | null; createdAt: string }`（sha256 不出 API 面）
  - Task 3/4 消费常量与魔数表；Task 10 的 web 侧 `CustomizationDocView` 与 api 同形。

- [x] **Step 2.1: 追加到 `packages/shared/src/customizations.ts` 尾部**

```ts
// —— customization-docs：上传限制与类型白名单（api 与 web 同源；design §3/§8）——
export const DOC_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const DOCS_PER_ENTRY = 20;
export const DOC_EXT_WHITELIST = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf', 'txt', 'md', 'csv', 'zip', '7z', 'rar'] as const;

/** 魔数表：白名单后缀 → 头部必须匹配的字节（键为小写后缀）。OOXML 与 zip 共享 zip 容器魔数，
 *  不做内部结构区分（后缀已白名单化，design §3）。文本类见 DOC_TEXT_EXTS（无魔数，以头 4KB 含 0x00 判伪装）。 */
export const DOC_MAGIC_BYTES: Readonly<Record<string, readonly number[]>> = {
  doc: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  xls: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  ppt: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  docx: [0x50, 0x4b, 0x03, 0x04],
  xlsx: [0x50, 0x4b, 0x03, 0x04],
  pptx: [0x50, 0x4b, 0x03, 0x04],
  zip: [0x50, 0x4b, 0x03, 0x04],
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d],
  '7z': [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c],
  rar: [0x52, 0x61, 0x72, 0x21],
};
export const DOC_TEXT_EXTS = ['txt', 'md', 'csv'] as const;

/** 上传件视图（两面同形；sha256 不出 API 面——design §5） */
export interface CustomizationDocView {
  id: number;
  filename: string;
  sizeBytes: number;
  contentType: string | null;
  uploadedByName: string | null;
  createdAt: string;
}
```

- [x] **Step 2.2: 审计白名单注释扩（`packages/kb-core/src/audit.ts` 的 `'customization'` 成员注释块）**

把 L32-35 的注释块替换为（kind 联合本身不动）：

```ts
  // 'customization'：定制台账写操作（create/update/delete/import/revision-add/revision-remove，
  //   customization-docs 追加 doc-upload/doc-delete）。detail 白名单
  //   {action, actor:{id,username,role}, customId[, models, customDate, changed, revisions, total,
  //   insertedCount, skippedCount, failedCount, failed:[{line,reason}], via:'entry',
  //   filename, bytes, sha256(前8位)]}——无敏感材料、无文件内容。
  // ⚠ sync_events.kind 是 VARCHAR(16) 且无 CHECK：本值 13 字符，勿加长。
  | 'customization';
```

- [x] **Step 2.3: 验证**

Run: `pnpm build`
Expected: shared 与 kb-core 编译通过（`index.ts` 已 `export * from './customizations'`，无需改导出）。

- [x] **Step 2.4: Commit**

```bash
git add packages/shared/src/customizations.ts packages/kb-core/src/audit.ts
git commit -m "feat(shared): 上传件限制常量/魔数表/CustomizationDocView + 审计白名单注释扩 doc-upload、doc-delete" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 2 组：存储服务层（apps/api）

### Task 3: DocStorageService——根解析/sanitize/魔数/sha256/staging-rename

**Files:**
- Create: `apps/api/src/customizations/doc-storage.service.ts`
- Create: `apps/api/src/customizations/doc-storage.service.spec.ts`

**Interfaces:**
- Consumes: Task 2 的 `DOC_EXT_WHITELIST` / `DOC_MAGIC_BYTES` / `DOC_TEXT_EXTS`。
- Produces（Task 4/5/6 消费，名字逐字）:
  - `resolveUploadRoot(override?: string): string`（模块级函数：`override ?? env KB_UPLOAD_ROOT ?? join(tmpdir(),'kb-uploads-dev')`）
  - `DOC_STORAGE_ROOT`（Symbol 注入令牌）、`DocStorageService`：
    - `root: string`（构造时 `resolve` 归一）
    - `sanitizeFilename(raw: unknown): string`（不合规则抛 400「文件名无效」）
    - `extOf(name: string): string`（小写后缀，无扩展名回 `''`）
    - `verifyStaging(stagingAbs: string, ext: string): Promise<{ sha256: string; bytes: number }>`（魔数不符抛 400「文件内容与扩展名不符」）
    - `commit(stagingAbs: string, storageKey: string): Promise<void>`（mkdir + rename）
    - `discard(abs: string): Promise<void>`（unlink，调用方 catch）
    - `absOf(storageKey: string): string`（越界抛错）
  - Task 5 追加 `openDownload`；Task 6 追加 `sweep`/`SweepReport`——都在本文件。

- [x] **Step 3.1: 写失败测试 `doc-storage.service.spec.ts`**

```ts
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { DocStorageService } from './doc-storage.service';

// ⚠️ mkdtempSync 必须放 beforeAll：describe.skipIf 的 describe 体收集期也会执行（vitest 2.1.9 实测坑）
let root: string;
let svc: DocStorageService;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'kb-doc-storage-'));
  svc = new DocStorageService(root);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BAD = (fn: () => unknown) => {
  try { fn(); return 'no-throw'; } catch (e) { return (e as BadRequestException).message; }
};

describe('sanitizeFilename（design §1.2）', () => {
  it('剥路径分量（\\ 与 / 都当分隔符）', () => {
    expect(svc.sanitizeFilename('..\\evil\\a.docx')).toBe('a.docx');
    expect(svc.sanitizeFilename('/etc/passwd')).toBe('passwd');
  });
  it('去控制字符、去尾部点与空格、中文原样保留', () => {
    expect(svc.sanitizeFilename('a\x00b\x1f.docx')).toBe('ab.docx');
    expect(svc.sanitizeFilename('报告.. ')).toBe('报告');
    expect(svc.sanitizeFilename('定制需求文档.doc')).toBe('定制需求文档.doc');
  });
  it('空/./..// 清洗后为空 → 400「文件名无效」', () => {
    expect(BAD(() => svc.sanitizeFilename(''))).toBe('文件名无效');
    expect(BAD(() => svc.sanitizeFilename('...'))).toBe('文件名无效');
    expect(BAD(() => svc.sanitizeFilename('/'))).toBe('文件名无效');
  });
  it('字节长 >255 截断且保留扩展名', () => {
    const long = '很'.repeat(140) + '.docx';   // 140*3=420 字节
    const out = svc.sanitizeFilename(long);
    expect(Buffer.byteLength(out)).toBe(255);
    expect(out.endsWith('.docx')).toBe(true);
  });
});

describe('extOf', () => {
  it('小写化；tar.gz 取末段；无扩展名回空串', () => {
    expect(svc.extOf('a.DOCX')).toBe('docx');
    expect(svc.extOf('archive.tar.gz')).toBe('gz');
    expect(svc.extOf('noext')).toBe('');
  });
});

describe('verifyStaging：魔数矩阵（design §3）', () => {
  const stage = (name: string, head: Buffer, pad = 64): string => {
    mkdirSync(join(root, '.staging'), { recursive: true });
    const p = join(root, '.staging', name);
    writeFileSync(p, Buffer.concat([head, Buffer.alloc(pad, 0x41)]));
    return p;
  };
  it.each([
    ['f.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
    ['f.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ['f.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d])],
    ['f.7z', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])],
    ['f.rar', Buffer.from([0x52, 0x61, 0x72, 0x21])],
    ['f.txt', Buffer.from('纯文本内容，无魔数要求')],
  ])('%s 正确魔数 → 通过且 sha256 与 node crypto 一致', async (name, head) => {
    const p = stage(name, head as Buffer);
    const out = await svc.verifyStaging(p, svc.extOf(name));
    expect(out.sha256).toBe(createHash('sha256').update(await import('node:fs/promises').then((m) => m.readFile(p))).digest('hex'));
    expect(out.bytes).toBe((head as Buffer).length + 64);
  });
  it.each([
    ['f.docx', Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'zip 容器写成 OLE2 头'],
    ['f.pdf', Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'zip 头冒充 pdf'],
    ['f.doc', Buffer.from([0xd0, 0xcf]), '比魔数还短'],
  ])('%s 魔数不符 → 400「文件内容与扩展名不符」', async (name, head) => {
    const p = stage(name, head as Buffer);
    await expect(svc.verifyStaging(p, svc.extOf(name))).rejects.toMatchObject({ message: '文件内容与扩展名不符' });
  });
  it('文本类伪装：头 4KB 内含 0x00 → 拒；纯文本 5KB → 过', async () => {
    const bad = stage('bin.txt', Buffer.concat([Buffer.from('text'), Buffer.from([0]), Buffer.alloc(5000, 0x42)]), 0);
    await expect(svc.verifyStaging(bad, 'txt')).rejects.toMatchObject({ message: '文件内容与扩展名不符' });
    const ok = stage('ok.txt', Buffer.alloc(5000, 0x43), 0);
    await expect(svc.verifyStaging(ok, 'txt')).resolves.toBeTruthy();
  });
});

describe('commit/absOf（目录布局 design §1.1）', () => {
  it('staging → customizations/<pid>/<cid>/<uuid>.<ext>，嵌套目录自动建', async () => {
    const p = join(root, '.staging', 'u1');
    mkdirSync(join(root, '.staging'), { recursive: true });
    writeFileSync(p, Buffer.from('x'));
    const key = 'customizations/3/42/1f9c0a0b-1111-2222-3333-444455556666.docx';
    await svc.commit(p, key);
    const { statSync, existsSync } = await import('node:fs');
    expect(existsSync(p)).toBe(false);
    expect(statSync(svc.absOf(key)).isFile()).toBe(true);
  });
  it('absOf 越界（../ 逃逸）→ 抛错不返回路径', () => {
    expect(() => svc.absOf('../escape.txt')).toThrow(/越界/);
  });
});
```

- [x] **Step 3.2: 跑测试确认失败**

Run: `pnpm test:unit -- doc-storage`
Expected: FAIL——`Cannot find module './doc-storage.service'`。

- [x] **Step 3.3: 实现 `doc-storage.service.ts`**

```ts
import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { DOC_MAGIC_BYTES, DOC_TEXT_EXTS } from '@kb/shared';

/** uploads 根解析（design §1.1）：显式注入（测试）> KB_UPLOAD_ROOT（容器 /data/uploads）
 *  > dev 默认 os.tmpdir()/kb-uploads-dev（无配置也可运行——spec 要求）。 */
export function resolveUploadRoot(override?: string): string {
  return override ?? process.env.KB_UPLOAD_ROOT ?? join(tmpdir(), 'kb-uploads-dev');
}

/** 测试注入令牌：new DocStorageService(tmpRoot) 直构亦可（装饰器在 DI 外不起作用） */
export const DOC_STORAGE_ROOT = Symbol('DOC_STORAGE_ROOT');

/** 定制上传件存储服务：纯 FS 职责、零 DB 依赖（service 层供库行集合与闸门）。
 *  目录布局：<root>/.staging/<uuid>（暂存，无扩展名）与
 *  <root>/customizations/<project_id>/<customization_id>/<uuid>.<ext>（最终键 = storage_key）。 */
@Injectable()
export class DocStorageService {
  readonly root: string;

  constructor(@Optional() @Inject(DOC_STORAGE_ROOT) rootOverride?: string) {
    this.root = resolve(resolveUploadRoot(rootOverride));
  }

  /** 原始文件名 sanitize（仅存库展示；design §1.2）：\ 转 / 后取 basename 剥路径分量 →
   *  去控制字符 → 去尾部点与空格 → 空 → 400；字节长 >255 截断且保留扩展名。Unicode 原样保留。 */
  sanitizeFilename(raw: unknown): string {
    let name = basename(String(raw ?? '').replaceAll('\\', '/'));
    name = name.replace(/[\x00-\x1f\x7f]/g, '');
    name = name.replace(/[. ]+$/, '');
    if (!name || name === '.' || name === '..' || name === '/') throw new BadRequestException('文件名无效');
    const ext = extname(name);                       // 含点，如 '.docx'
    let stem = name.slice(0, name.length - ext.length);
    const maxStemBytes = 255 - Buffer.byteLength(ext);
    while (stem.length > 0 && Buffer.byteLength(stem) > maxStemBytes) stem = stem.slice(0, -1);
    if (!stem) throw new BadRequestException('文件名无效');
    return stem + ext;
  }

  /** 小写后缀（无扩展名回 ''）；白名单判定在调用方（fileFilter 与 service 各查一遍） */
  extOf(name: string): string {
    const i = name.lastIndexOf('.');
    return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
  }

  /** 单遍流式读 staging 文件：sha256 全量 + 头部窗口魔数校验（design §2 ②/§3）。
   *  魔数不符抛 400；不负责 unlink——调用方 catch-all 统一回收。 */
  async verifyStaging(stagingAbs: string, ext: string): Promise<{ sha256: string; bytes: number }> {
    const HEAD_WINDOW = 4096;   // 文本类伪装判定观察窗（design §3：头 4KB 含 0x00 → 二进制伪装）
    const hash = createHash('sha256');
    let bytes = 0;
    let head = Buffer.alloc(0);
    await new Promise<void>((resolveP, reject) => {
      const rs = createReadStream(stagingAbs);
      rs.on('data', (chunk: Buffer) => {
        if (head.length < HEAD_WINDOW) head = Buffer.concat([head, chunk.subarray(0, HEAD_WINDOW - head.length)]);
        hash.update(chunk);
        bytes += chunk.length;
      });
      rs.on('error', reject);
      rs.on('end', resolveP);
    });
    const magic = DOC_MAGIC_BYTES[ext];
    if (magic) {
      const ok = head.length >= magic.length && magic.every((b, i) => head[i] === b);
      if (!ok) throw new BadRequestException('文件内容与扩展名不符');
    } else if ((DOC_TEXT_EXTS as readonly string[]).includes(ext)) {
      if (head.includes(0)) throw new BadRequestException('文件内容与扩展名不符');
    }
    return { sha256: hash.digest('hex'), bytes };
  }

  /** 最终键拼装（路径段全部服务端生成；design §1.1） */
  finalKey(projectId: number, cid: number, ext: string): string {
    return `customizations/${projectId}/${cid}/${randomUUID()}.${ext}`;
  }

  /** 提交：插库成功后 staging → 最终键（同文件系统 rename 原子；design §2 ④） */
  async commit(stagingAbs: string, storageKey: string): Promise<void> {
    const final = this.absOf(storageKey);
    await mkdir(dirname(final), { recursive: true });
    await rename(stagingAbs, final);
  }

  /** 回收（best-effort：调用方 .catch 吞错） */
  async discard(abs: string): Promise<void> {
    await unlink(abs);
  }

  /** 相对键 → 绝对路径；防御 storage_key 越界（库行被篡改时不给任意读开路） */
  absOf(storageKey: string): string {
    const abs = resolve(this.root, storageKey);
    if (abs !== this.root && !abs.startsWith(this.root + sep)) {
      throw new Error(`storage_key 越界：${storageKey}`);
    }
    return abs;
  }
}
```

- [x] **Step 3.4: 跑测试确认通过**

Run: `pnpm test:unit -- doc-storage`
Expected: PASS（sanitize 4 组 + extOf + 魔数 9 用例 + commit/absOf 2 用例）。

Run: `pnpm build` → Expected: 通过。

- [x] **Step 3.5: Commit**

```bash
git add apps/api/src/customizations/doc-storage.service.ts apps/api/src/customizations/doc-storage.service.spec.ts
git commit -m "feat(api): DocStorageService——uploads 根解析/文件名 sanitize/魔数与 sha256 流式校验/staging-rename" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 4: 上传管道（闸门/计数/插库/审计/rename 顺序 + docsCount 进列表 SQL）

**Files:**
- Modify: `apps/api/src/customizations/customizations.service.ts`（构造注入 storage、SELECT_ENTRY/EntryDbRow/CustomizationView/groupCustomizationViews、docs 上传方法族与 `insertDocRow` 私有件）
- Modify: `apps/api/src/customizations/customizations.module.ts`（providers 加 DocStorageService）
- Modify: `apps/api/src/customization-entry/customization-entry.service.ts`（mine SQL 加 JOIN 投影）
- Modify: `apps/api/src/customizations/customizations.service.spec.ts`（makeSvc 补 storage 参数）
- Create: `apps/api/src/customizations/customizations-docs.service.spec.ts`（fake DataSource + 真实 tmp）

**Interfaces:**
- Consumes: Task 2 常量、Task 3 `DocStorageService` 全部方法；既有 `writeAudit`、`assertWritable` 句式、`SessionUser`。
- Produces（Task 5/7/8/9 消费，签名逐字）:
  - `docUploadLedger(projectId: number, cid: number, staged: StagedUpload, actor: SessionUser): Promise<CustomizationDocView>`
  - `docUploadEntry(cid: number, staged: StagedUpload, actor: SessionUser): Promise<CustomizationDocView>`（审计带 `via:'entry'`）
  - `StagedUpload = { path: string; originalname: string; mimetype: string; size: number }`（本文件导出；Task 7 的 HTTP 层构造它）
  - `CustomizationView.docFiles: number`（组装修配，Task 10 web 同步）
  - 私有 `insertDocRow(mgr, cid, projectId, doc, via, actor)`（count + INSERT + 审计，供两入口复用）

- [x] **Step 4.1: 写失败测试 `customizations-docs.service.spec.ts`（先建骨架与上传路径用例）**

```ts
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomizationsService, type StagedUpload } from './customizations.service';
import { DocStorageService } from './doc-storage.service';

const actor = { id: 9, username: 'czhang', role: 'customizer' } as never;
const ledgerActor = { id: 2, username: 'padmin', role: 'user' } as never;

/** 内存 fake：条目 {id,project_id,created_by} + docs 行 + 审计。路由键取自服务实际 SQL 原文。
 *  ⚠️ $N 占位符从 1 起、params 下标从 0 起——每条路由的参数序逐处标注。 */
interface FakeEntry { id: number; project_id: number; created_by: number | null }
interface FakeDoc { id: number; customization_id: number; filename: string; storage_key: string; size_bytes: number; content_type: string | null; sha256: string; uploaded_by: number; created_at: Date }

function makeDs(opts: { entries?: FakeEntry[]; docs?: FakeDoc[]; disabled?: boolean; knowUsers?: boolean } = {}) {
  const entries = opts.entries ?? [{ id: 42, project_id: 3, created_by: 9 }];
  const docs = [...(opts.docs ?? [])];
  const audits: Array<Record<string, unknown>> = [];
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let nextDocId = 1;
  const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    queries.push({ sql, params });
    if (sql.includes('INSERT INTO sync_events')) {
      // writeAudit：$1=project_id(params[0])、$2=kind(1)、$3=status(2)、$4=detail(3)
      audits.push({ project_id: params[0], kind: params[1], status: params[2], detail: JSON.parse(String(params[3])) });
      return;
    }
    if (sql.includes('FOR UPDATE OF c') && sql.includes('c.created_by = $2')) {
      // 录入面闸门：$1=cid(params[0])、$2=actor.id(params[1])
      return entries.filter((e) => e.id === params[0] && e.created_by === params[1])
        .map((e) => ({ id: e.id, project_id: e.project_id, disabled_at: opts.disabled ? new Date() : null }));
    }
    if (sql.includes('FOR UPDATE OF c')) {
      // 台账面闸门：$1=cid(params[0])、$2=projectId(params[1])
      return entries.filter((e) => e.id === params[0] && e.project_id === params[1])
        .map((e) => ({ id: e.id, disabled_at: opts.disabled ? new Date() : null }));
    }
    if (sql.includes('SELECT count(*)::int AS n FROM customization_docs')) {
      return [{ n: docs.filter((d) => d.customization_id === params[0]).length }];   // $1=cid(params[0])
    }
    if (sql.startsWith('INSERT INTO customization_docs')) {
      // INSERT 参数序：$1=cid(0)、$2=filename(1)、$3=storage_key(2)、$4=size_bytes(3)、$5=content_type(4)、$6=sha256(5)、$7=uploaded_by(6)
      const row: FakeDoc = { id: nextDocId++, customization_id: params[0] as number, filename: params[1] as string,
        storage_key: params[2] as string, size_bytes: params[3] as number, content_type: params[4] as string | null,
        sha256: params[5] as string, uploaded_by: params[6] as number, created_at: new Date() };
      docs.push(row);
      return [{ id: row.id, created_at: row.created_at }];
    }
    if (sql.startsWith('DELETE FROM customization_docs')) {
      // $1=docId(params[0])、$2=cid(params[1])
      const i = docs.findIndex((d) => d.id === params[0] && d.customization_id === params[1]);
      return i < 0 ? [] : [docs.splice(i, 1)[0]].map((d) => ({ filename: d.filename, size_bytes: d.size_bytes, storage_key: d.storage_key }));
    }
    if (sql.includes('FROM customization_docs d LEFT JOIN users')) {
      // 列表：$1=cid(params[0])；uploaded_by_name 由 knowUsers 决定命中与否
      return docs.filter((d) => d.customization_id === params[0])
        .map((d) => ({ id: d.id, filename: d.filename, size_bytes: d.size_bytes, content_type: d.content_type,
          uploaded_by_name: opts.knowUsers ? `u${d.uploaded_by}` : null, created_at: d.created_at }));
    }
    if (sql.includes('FROM customization_docs WHERE id = $1 AND customization_id = $2')) {
      // 下载单行：$1=docId(params[0])、$2=cid(params[1])
      return docs.filter((d) => d.id === params[0] && d.customization_id === params[1]);
    }
    if (sql.includes('SELECT id FROM customizations WHERE id = $1 AND created_by = $2')) {
      // 录入面读闸（列表/下载/删除前置）：$1=cid(params[0])、$2=actor.id(params[1])
      return entries.filter((e) => e.id === params[0] && e.created_by === params[1]).map((e) => ({ id: e.id }));
    }
    if (sql.startsWith('SELECT c.id, c.custom_id')) {
      // requireEntry/SELECT_ENTRY 族：$1=projectId(params[0])、$2=cid(params[1])（WHERE 变体由原文 includes 区分）
      let rows = entries.filter((e) => e.project_id === params[0]);
      if (sql.includes('AND c.id=$2')) rows = rows.filter((e) => e.id === params[1]);
      return rows.map((e) => ({ id: e.id, custom_id: 'FF1', models: ['V200'], custom_date: '2026-01-01', summary: null, category: null,
        customer: null, status: 'in_progress', release_confirm_by: null, release_publish_by: null, release_firmware: null,
        release_date: null, doc_links: [], created_at: new Date(), updated_at: new Date(), docs_count: docs.filter((d) => d.customization_id === e.id).length }));
    }
    if (sql.includes('SELECT id, disabled_at FROM projects')) return [{ id: params[0], disabled_at: opts.disabled ? new Date() : null }];
    if (sql.includes('SELECT id FROM projects')) return [{ id: params[0] }];
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  return { docs, audits, queries, query: exec,
    transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>): Promise<T> => fn({ query: exec }) } as never;
}

// ⚠️ mkdtempSync 放 beforeAll（describe.skipIf 收集期执行坑）
let root: string;
let storage: DocStorageService;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'kb-docs-svc-')); storage = new DocStorageService(root); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** 造一个已落 staging 的合法上传体（docx = zip 容器魔数） */
function stageDocx(name = '定制需求文档.docx', size = 100): StagedUpload {
  mkdirSync(join(root, '.staging'), { recursive: true });
  const p = join(root, '.staging', randomUUID());
  writeFileSync(p, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(size, 0x41)]));
  return { path: p, originalname: name, mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: size + 4 };
}
const exists = (p: string) => { try { require('node:fs').statSync(p); return true; } catch { return false; } };

describe('docUploadLedger（design §2 顺序：魔数→事务{FOR UPDATE/闸/count/insert/审计}→rename）', () => {
  it('成功：行落库、文件落最终键、审计 detail 键严格等于白名单（无 via）', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    const staged = stageDocx();
    const view = await svc.docUploadLedger(3, 42, staged, ledgerActor);
    expect(view.filename).toBe('定制需求文档.docx');
    expect(view.uploadedByName).toBe('padmin');
    expect(d.docs).toHaveLength(1);
    expect(d.docs[0].storage_key).toMatch(/^customizations\/3\/42\/[0-9a-f-]+\.docx$/);   // 路径段全服务端生成
    expect(exists(staged.path)).toBe(false);            // staging 已 rename 走
    expect(exists(storage.absOf(d.docs[0].storage_key))).toBe(true);
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'bytes', 'filename', 'sha256']);
    expect(d.audits[0].detail).toMatchObject({ action: 'doc-upload', filename: '定制需求文档.docx', bytes: 104,
      sha256: (d.docs[0].sha256 as string).slice(0, 8) });
  });
  it('魔数不符：400 + staging 回收 + 零插库零审计', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    mkdirSync(join(root, '.staging'), { recursive: true });
    const p = join(root, '.staging', randomUUID());
    writeFileSync(p, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), Buffer.alloc(50, 0x41)]));   // OLE2 冒充 docx
    await expect(svc.docUploadLedger(3, 42, { path: p, originalname: 'fake.docx', mimetype: 'x', size: 54 }, ledgerActor))
      .rejects.toMatchObject({ message: '文件内容与扩展名不符' });
    expect(exists(p)).toBe(false);
    expect(d.docs).toHaveLength(0);
    expect(d.audits).toHaveLength(0);
  });
  it('FOR UPDATE 闸门 SQL 路由（串行化锚点，design §2.1）', async () => {
    const d = makeDs();
    await new CustomizationsService(d as never, storage).docUploadLedger(3, 42, stageDocx(), ledgerActor);
    expect(d.queries.some((q) => q.sql.includes('FOR UPDATE OF c') && q.params[0] === 42 && q.params[1] === 3)).toBe(true);
  });
  it('停用 409：事务内闸门拒绝 + staging 回收', async () => {
    const d = makeDs({ disabled: true });
    const svc = new CustomizationsService(d as never, storage);
    const staged = stageDocx();
    await expect(svc.docUploadLedger(3, 42, staged, ledgerActor))
      .rejects.toMatchObject({ message: '项目已停用，无法维护定制台账；请先恢复' });
    expect(exists(staged.path)).toBe(false);
    expect(d.docs).toHaveLength(0);
  });
  it('count 已满 20：400 + staging 回收', async () => {
    const docs = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, customization_id: 42, filename: `a${i}.txt`,
      storage_key: `customizations/3/42/k${i}.txt`, size_bytes: 1, content_type: null, sha256: '0'.repeat(64), uploaded_by: 9, created_at: new Date() }));
    const d = makeDs({ docs });
    const svc = new CustomizationsService(d as never, storage);
    const staged = stageDocx();
    await expect(svc.docUploadLedger(3, 42, staged, ledgerActor)).rejects.toMatchObject({ message: '每条定制最多上传 20 个文档' });
    expect(exists(staged.path)).toBe(false);
    expect(d.docs).toHaveLength(20);
  });
});

describe('docUploadEntry（录入员面）', () => {
  it('成功：审计带 via:entry；他人条目 404 同形且零写', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await svc.docUploadEntry(42, stageDocx(), actor);
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'bytes', 'filename', 'sha256', 'via']);
    expect(d.audits[0].detail).toMatchObject({ via: 'entry' });
    const other = makeDs({ entries: [{ id: 43, project_id: 3, created_by: 8 }] });
    const svc2 = new CustomizationsService(other as never, storage);
    const staged = stageDocx();
    await expect(svc2.docUploadEntry(43, staged, actor)).rejects.toMatchObject({ message: '定制条目不存在' });
    expect(exists(staged.path)).toBe(false);
    expect(other.docs).toHaveLength(0);
  });
});
```

- [x] **Step 4.2: 跑测试确认失败**

Run: `pnpm test:unit -- customizations-docs`
Expected: FAIL——`docUploadLedger` 不存在/构造参数不匹配。

- [x] **Step 4.3: 实现 service 侧（`customizations.service.ts`）**

1) import 段补：`import { randomUUID } from 'node:crypto';`、`import { DOC_MAX_FILE_BYTES, DOCS_PER_ENTRY, type CustomizationDocView } from '@kb/shared';`、`import { DocStorageService } from './doc-storage.service';`、`NotFoundException` 已有则复用。
2) 构造（L148）改：

```ts
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly storage: DocStorageService,
  ) {}
```

3) 导出 StagedUpload（放在文件头部 interface 区）：

```ts
/** multipart 已落 staging 的上传体（HTTP 层由 multer file 构造；design §2 ②） */
export interface StagedUpload { path: string; originalname: string; mimetype: string; size: number }
```

4) SELECT_ENTRY 改为（docsCount 子查询，Design §5；注意保持「const 尾部无 WHERE、调用方拼接」的既有用法不变）：

```ts
const SELECT_ENTRY = `SELECT c.id, c.custom_id, c.models, to_char(c.custom_date,'YYYY-MM-DD') AS custom_date,
  c.summary, c.category, c.customer, c.status,
  c.release_confirm_by, c.release_publish_by, c.release_firmware,
  to_char(c.release_date,'YYYY-MM-DD') AS release_date,
  c.doc_links, c.created_at, c.updated_at, coalesce(dc.n, 0) AS docs_count
  FROM customizations c
  LEFT JOIN (SELECT customization_id, count(*)::int AS n FROM customization_docs GROUP BY 1) dc ON dc.customization_id = c.id`;
```

5) `CustomizationView` 加字段 `docFiles: number;`（放 `docLinks` 之后）；`EntryDbRow` 加 `docs_count?: number;`（可选：fake 行可缺省）；`groupCustomizationViews` 的 map 里加一行 `docFiles: e.docs_count ?? 0,`（放 `docLinks: ...` 之后）。零 N+1——一次 JOIN 出计数。
6) service 类内加方法族（放 `remove` 之后、`// ---------- 内部` 之前）：

```ts
  // ---------- customization-docs：上传（design §2：魔数→事务{闸门/count/insert/审计}→rename）----------

  /** 台账面上传：闸门 = 归属（404 同形）+ 停用（409）+ FOR UPDATE 串行化 + count ≤20。
   *  失败回收统一在 catch-all——staging 零残留是硬约束（spec ①）。 */
  async docUploadLedger(projectId: number, cid: number, staged: StagedUpload, actor: SessionUser): Promise<CustomizationDocView> {
    const pre = this.precheckUpload(staged);
    try {
      const verified = await this.storage.verifyStaging(staged.path, pre.ext);
      const { key, row } = await this.ds.transaction(async (mgr) => {
        // $1=cid(params[0])、$2=projectId(params[1])——FOR UPDATE OF c 把并发上传压成串行（count 上限防绕，design §2.1）
        const gate = (await mgr.query(
          `SELECT c.id, p.disabled_at FROM customizations c JOIN projects p ON p.id = c.project_id
           WHERE c.id = $1 AND c.project_id = $2 FOR UPDATE OF c`,
          [cid, projectId],
        )) as Array<{ id: number; disabled_at: Date | null }>;
        if (!gate[0]) throw new NotFoundException('定制条目不存在');
        if (gate[0].disabled_at) throw new ConflictException('项目已停用，无法维护定制台账；请先恢复');
        return this.insertDocRow(mgr, cid, projectId, { ...pre, contentType: staged.mimetype || null, bytes: verified.bytes, sha256: verified.sha256 }, null, actor);
      });
      await this.storage.commit(staged.path, key).catch(() => {
        // rename 失败（磁盘满/权限）：行留库（下载 410 显式暴露，镜像规则不动库）+ 回收 staging + 500（design §2.1）
        throw new InternalServerErrorException('文件保存失败，请稍后重试或联系管理员');
      });
      return { id: row.id, filename: pre.filename, sizeBytes: verified.bytes, contentType: staged.mimetype || null,
        uploadedByName: actor.username, createdAt: new Date(row.created_at).toISOString() };
    } catch (e) {
      await this.storage.discard(staged.path).catch(() => {});   // 任一失败分支：回收 staging（零残留）
      throw e;
    }
  }

  /** 录入员面上传：created_by=当前用户 否则 404 同形（防枚举）；审计带 via:'entry'（照 createAs 先例） */
  async docUploadEntry(cid: number, staged: StagedUpload, actor: SessionUser): Promise<CustomizationDocView> {
    const pre = this.precheckUpload(staged);
    try {
      const verified = await this.storage.verifyStaging(staged.path, pre.ext);
      const { key, row } = await this.ds.transaction(async (mgr) => {
        // $1=cid(params[0])、$2=actor.id(params[1])——归属边界 + 行锁 + 停用 409 一查询收口
        const gate = (await mgr.query(
          `SELECT c.id, c.project_id, p.disabled_at FROM customizations c JOIN projects p ON p.id = c.project_id
           WHERE c.id = $1 AND c.created_by = $2 FOR UPDATE OF c`,
          [cid, actor.id],
        )) as Array<{ id: number; project_id: number; disabled_at: Date | null }>;
        if (!gate[0]) throw new NotFoundException('定制条目不存在');
        if (gate[0].disabled_at) throw new ConflictException('项目已停用，无法维护定制台账；请先恢复');
        return this.insertDocRow(mgr, cid, gate[0].project_id, { ...pre, contentType: staged.mimetype || null, bytes: verified.bytes, sha256: verified.sha256 }, 'entry', actor);
      });
      await this.storage.commit(staged.path, key).catch(() => {
        throw new InternalServerErrorException('文件保存失败，请稍后重试或联系管理员');
      });
      return { id: row.id, filename: pre.filename, sizeBytes: verified.bytes, contentType: staged.mimetype || null,
        uploadedByName: actor.username, createdAt: new Date(row.created_at).toISOString() };
    } catch (e) {
      await this.storage.discard(staged.path).catch(() => {});
      throw e;
    }
  }

  /** 上传前置归一：文件名 sanitize + 后缀白名单 + 空文件/大小复核（fileFilter 已拦过一遍，service 独立可测故再查） */
  private precheckUpload(staged: StagedUpload): { filename: string; ext: string } {
    const filename = this.storage.sanitizeFilename(staged.originalname);
    const ext = this.storage.extOf(filename);
    if (!ext || !(DOC_EXT_WHITELIST as readonly string[]).includes(ext)) {
      throw new BadRequestException('不支持的文件类型，仅允许办公文档与常用归档格式');
    }
    if (staged.size === 0) throw new BadRequestException('不能上传空文件');
    if (staged.size > DOC_MAX_FILE_BYTES) throw new BadRequestException('单个文件不能超过 50MB');
    return { filename, ext };
  }

  /** 事务内插库：count 判定 + INSERT（storage_key 服务端拼装）+ 审计。两入口复用。 */
  private async insertDocRow(
    mgr: { query: DataSource['query'] },
    cid: number,
    projectId: number,
    doc: { filename: string; ext: string; contentType: string | null; bytes: number; sha256: string },
    via: 'entry' | null,
    actor: SessionUser,
  ): Promise<{ key: string; row: { id: number; created_at: Date } }> {
    // count：$1=cid(params[0])——事务内判定，配合 FOR UPDATE 才闭得住并发
    const cnt = (await mgr.query('SELECT count(*)::int AS n FROM customization_docs WHERE customization_id = $1', [cid])) as Array<{ n: number }>;
    if ((cnt[0]?.n ?? 0) >= DOCS_PER_ENTRY) throw new BadRequestException('每条定制最多上传 20 个文档');
    const key = this.storage.finalKey(projectId, cid, doc.ext);
    // INSERT 参数序：$1=customization_id(0)、$2=filename(1)、$3=storage_key(2)、$4=size_bytes(3)、$5=content_type(4)、$6=sha256(5)、$7=uploaded_by(6)
    const rows = (await mgr.query(
      `INSERT INTO customization_docs (customization_id, filename, storage_key, size_bytes, content_type, sha256, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
      [cid, doc.filename, key, doc.bytes, doc.contentType, doc.sha256, actor.id],
    )) as Array<{ id: number; created_at: Date }>;
    await writeAudit(mgr, projectId, 'customization', 'ok', {
      action: 'doc-upload',
      ...(via ? { via } : {}),
      filename: doc.filename,
      bytes: doc.bytes,
      sha256: doc.sha256.slice(0, 8),
      actor: { id: actor.id, username: actor.username, role: actor.role },
    });
    return { key, row: rows[0] };
  }
```

注意：import 里补 `InternalServerErrorException`；`DOC_EXT_WHITELIST` 加进 @kb/shared import。

7) `customizations.module.ts` providers 加 `DocStorageService`：

```ts
providers: [CustomizationsService, DocStorageService],
```

8) `customization-entry.service.ts` 的 `mine`（L64-72）SELECT 投影加 `coalesce(dc.n, 0) AS docs_count` 与同款 LEFT JOIN（FROM 子句在 `JOIN projects p ON p.id = c.project_id` 之后追加）：

```ts
    const entries = (await this.ds.query(
      `SELECT c.id, c.project_id, p.name AS project_name, c.custom_id, c.models,
              to_char(c.custom_date,'YYYY-MM-DD') AS custom_date, c.summary, c.category, c.customer, c.status,
              c.release_confirm_by, c.release_publish_by, c.release_firmware,
              to_char(c.release_date,'YYYY-MM-DD') AS release_date, c.doc_links, c.created_at, c.updated_at,
              coalesce(dc.n, 0) AS docs_count
       FROM customizations c JOIN projects p ON p.id = c.project_id
       LEFT JOIN (SELECT customization_id, count(*)::int AS n FROM customization_docs GROUP BY 1) dc ON dc.customization_id = c.id
       WHERE c.created_by = $1 ORDER BY c.id DESC`,
      [actor.id],
    )) as Array<EntryDbRow & { project_id: number; project_name: string }>;
```

9) 既有 `customizations.service.spec.ts` L172 的 makeSvc 补 storage（beforeAll 建 tmp）：

```ts
import { DocStorageService } from './doc-storage.service';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// ⚠️ mkdtempSync 放 beforeAll（describe.skipIf 收集期执行坑）
let storageRoot: string;
beforeAll(() => { storageRoot = mkdtempSync(join(tmpdir(), 'kb-cust-spec-')); });
afterAll(() => rmSync(storageRoot, { recursive: true, force: true }));
const makeSvc = (d: ReturnType<typeof makeDs>) => new CustomizationsService(d as never, new DocStorageService(storageRoot));
```

（`customization-entry.service.spec.ts` 的 ledger 是 vi.fn mock，不需要改。）

- [x] **Step 4.4: 跑测试确认通过 + 既有回归**

Run: `pnpm test:unit -- customizations-docs`
Expected: PASS（上传 7 用例）。既有 spec 的 fake 路由 `startsWith('SELECT c.id, c.custom_id')` 仍命中新 SELECT_ENTRY（前缀未变），行缺 `docs_count` 由 `?? 0` 兜底——若有个别 toEqual 整视图断言因新增 `docFiles` 失败，给断言对象补 `docFiles: 0`（不改语义）。

Run: `pnpm test:unit -- customizations && pnpm test:unit -- customization-entry`
Expected: 既有用例全绿（entry spec 若有 mine SQL 原文断言，按新 SELECT 同步断言文本）。

Run: `pnpm build` → Expected: 通过。

- [x] **Step 4.5: Commit**

```bash
git add apps/api/src/customizations/ apps/api/src/customization-entry/customization-entry.service.ts
git commit -m "feat(api): docs 上传管道——FOR UPDATE 闸门/count 上限/staging-rename 两阶段/审计 doc-upload(+via) + docsCount 进列表 SQL" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 5: 下载（410/StreamableFile/RFC 5987）+ 列表 + 删除（best-effort unlink）

**Files:**
- Modify: `apps/api/src/customizations/doc-storage.service.ts`（追加 `openDownload` + `contentDispositionValue` 纯函数）
- Modify: `apps/api/src/customizations/customizations.service.ts`（追加列表/下载/删除方法族 + Logger）
- Modify: `apps/api/src/customizations/customizations-docs.service.spec.ts`（追加读删面用例）

**Interfaces:**
- Consumes: Task 3 `absOf`、Task 4 service 骨架；既有 `requireEntry`/`assertWritable`。
- Produces（Task 7/8 消费，签名逐字）:
  - `docListLedger(projectId, cid): Promise<CustomizationDocView[]>` / `docListEntry(cid, actor)`
  - `DocDownload = { filename: string; contentType: string | null; sizeBytes: number; stream: Readable }`（service 导出）
  - `docDownloadLedger(projectId, cid, docId): Promise<DocDownload>` / `docDownloadEntry(cid, actor, docId)`
  - `docDeleteLedger(projectId, cid, docId, actor): Promise<void>` / `docDeleteEntry(cid, actor, docId)`
  - `contentDispositionValue(filename: string): string`（controller 头拼装用）

- [x] **Step 5.1: 写失败测试（追加到 `customizations-docs.service.spec.ts`）**

```ts
describe('docList / docDownload / docDelete（design §4/§5）', () => {
  const seedDoc = async (svc: CustomizationsService, cid = 42): Promise<{ id: number; key: string }> => {
    await svc.docUploadLedger(3, cid, stageDocx(), ledgerActor);
    const d = makeDs();
    void d;
    return { id: 0, key: '' };
  };
  it('docList：join users 取 uploadedByName；size_bytes Number 归一', async () => {
    const d = makeDs({ knowUsers: true, docs: [{ id: 7, customization_id: 42, filename: '需求.pdf', storage_key: 'customizations/3/42/x.pdf',
      size_bytes: 2048, content_type: 'application/pdf', sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date('2026-10-27T08:00:00Z') }] });
    const svc = new CustomizationsService(d as never, storage);
    const list = await svc.docListLedger(3, 42);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 7, filename: '需求.pdf', sizeBytes: 2048, uploadedByName: 'u9' });
    expect(typeof list[0].createdAt).toBe('string');
  });
  it('docList 边界：跨项目 cid → 404 同形；录入面他人条目 → 404 同形', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await expect(svc.docListLedger(999, 42)).rejects.toMatchObject({ message: '定制条目不存在' });
    const other = makeDs({ entries: [{ id: 43, project_id: 3, created_by: 8 }] });
    await expect(new CustomizationsService(other as never, storage).docListEntry(43, actor))
      .rejects.toMatchObject({ message: '定制条目不存在' });
  });
  it('docDownload：正常返回流与元数据；库行在而盘缺 → 410 中文', async () => {
    const d = makeDs({ docs: [{ id: 7, customization_id: 42, filename: '需求.pdf', storage_key: 'customizations/3/42/gone.pdf',
      size_bytes: 10, content_type: 'application/pdf', sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    const svc = new CustomizationsService(d as never, storage);
    await expect(svc.docDownloadLedger(3, 42, 7)).rejects.toMatchObject({ status: 410, message: '文件已不在服务器上（可能已被清理），请联系管理员核对' });
    const ok = makeDs({ docs: [{ id: 8, customization_id: 42, filename: '需求.pdf', storage_key: 'customizations/3/42/ok.pdf',
      size_bytes: 10, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    mkdirSync(join(root, 'customizations/3/42'), { recursive: true });
    writeFileSync(join(root, 'customizations/3/42/ok.pdf'), Buffer.from('%PDF-1.4xxxxx'));
    const dl = await new CustomizationsService(ok as never, storage).docDownloadLedger(3, 42, 8);
    expect(dl.filename).toBe('需求.pdf');
    expect(dl.contentType).toBeNull();
    expect(dl.sizeBytes).toBe(14);
  });
  it('docDelete：事务删行+审计（含 bytes/filename/via）→ 提交后 unlink 物理文件', async () => {
    const d = makeDs({ docs: [{ id: 7, customization_id: 42, filename: '需求.pdf', storage_key: 'customizations/3/42/x.pdf',
      size_bytes: 2048, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    mkdirSync(join(root, 'customizations/3/42'), { recursive: true });
    const abs = join(root, 'customizations/3/42/x.pdf');
    writeFileSync(abs, Buffer.from('%PDF-1.4'));
    await new CustomizationsService(d as never, storage).docDeleteLedger(3, 42, 7, ledgerActor);
    expect(d.docs).toHaveLength(0);
    expect(d.audits[0].detail).toMatchObject({ action: 'doc-delete', filename: '需求.pdf', bytes: 2048 });
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'bytes', 'filename']);
    expect(exists(abs)).toBe(false);
  });
  it('docDelete best-effort：物理删除失败不误报（响应仍正确，清扫兜底——spec ④）', async () => {
    const d = makeDs({ docs: [{ id: 7, customization_id: 42, filename: 'x.txt', storage_key: 'customizations/3/42/y.txt',
      size_bytes: 5, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    class FailDiscard extends DocStorageService { async discard(): Promise<void> { throw new Error('EACCES 模拟'); } }
    const svc = new CustomizationsService(d as never, new FailDiscard(root) as DocStorageService);
    await expect(svc.docDeleteLedger(3, 42, 7, ledgerActor)).resolves.toBeUndefined();
    expect(d.docs).toHaveLength(0);   // 库行已删、审计已写——物理残留由清扫回收
  });
  it('docDelete 404：无行 →「文档不存在」；录入面他人条目 →「定制条目不存在」', async () => {
    const d = makeDs();
    const svc = new CustomizationsService(d as never, storage);
    await expect(svc.docDeleteLedger(3, 42, 999, ledgerActor)).rejects.toMatchObject({ message: '文档不存在' });
    const other = makeDs({ entries: [{ id: 43, project_id: 3, created_by: 8 }] });
    await expect(new CustomizationsService(other as never, storage).docDeleteEntry(43, actor, 1))
      .rejects.toMatchObject({ message: '定制条目不存在' });
  });
  it('contentDispositionValue：RFC 5987，ASCII 段兜底', () => {
    expect(contentDispositionValue('定制需求文档.doc'))
      .toBe(`attachment; filename="download"; filename*=UTF-8''${encodeURIComponent('定制需求文档.doc')}`);
  });
});

import { contentDispositionValue } from './doc-storage.service';
```

（import 提到文件顶部与其他 import 合并；`seedDoc` 辅助不需要——上面已内联，删掉该死代码。）

- [x] **Step 5.2: 跑测试确认失败**

Run: `pnpm test:unit -- customizations-docs`
Expected: FAIL——`docListLedger`/`openDownload`/`contentDispositionValue` 不存在。

- [x] **Step 5.3: 实现**

1) `doc-storage.service.ts` 追加：

```ts
import { HttpException, HttpStatus } from '@nestjs/common';   // 并入既有 @nestjs/common import
import type { Readable } from 'node:stream';

/** 下载响应头（RFC 5987：中文不乱码；ASCII 段兜底旧客户端——design §4.1） */
export function contentDispositionValue(filename: string): string {
  return `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
```

DocStorageService 类内追加：

```ts
  /** 下载打开：stat 缺失（行在盘丢）→ 410 显式暴露，不回空文件（design §4.1 镜像规则） */
  async openDownload(storageKey: string): Promise<{ stream: Readable; size: number }> {
    const abs = this.absOf(storageKey);
    const st = await stat(abs).catch(() => null);
    if (!st || !st.isFile()) {
      throw new HttpException('文件已不在服务器上（可能已被清理），请联系管理员核对', HttpStatus.GONE);
    }
    return { stream: createReadStream(abs), size: st.size };
  }
```

（`stat` 并入 `node:fs/promises` import。）

2) `customizations.service.ts` 追加方法族与类型（import 补 `import type { Readable } from 'node:stream';`、`import { Logger } from '@nestjs/common';`；类字段 `private readonly logger = new Logger(CustomizationsService.name);`）：

```ts
  // ---------- customization-docs：读面与删除（design §4/§5）----------

  /** 上传件明细列表：按需拉取（台账详情卡选中时 / 录入页展开时）；读面不闸停用 */
  async docListLedger(projectId: number, cid: number): Promise<CustomizationDocView[]> {
    await this.requireEntry(projectId, cid);
    return this.listDocRows(cid);
  }

  async docListEntry(cid: number, actor: SessionUser): Promise<CustomizationDocView[]> {
    const own = (await this.ds.query('SELECT id FROM customizations WHERE id = $1 AND created_by = $2', [
      cid, actor.id,   // $1=cid(params[0])、$2=actor.id(params[1])
    ])) as unknown[];
    if (!own[0]) throw new NotFoundException('定制条目不存在');
    return this.listDocRows(cid);
  }

  private async listDocRows(cid: number): Promise<CustomizationDocView[]> {
    // $1=cid(params[0])；size_bytes 是 BIGINT——pg 原生查询回字符串，读侧 Number() 归一
    const rows = (await this.ds.query(
      `SELECT d.id, d.filename, d.size_bytes, d.content_type, u.username AS uploaded_by_name, d.created_at
       FROM customization_docs d LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.customization_id = $1 ORDER BY d.id`,
      [cid],
    )) as Array<{ id: number; filename: string; size_bytes: string | number; content_type: string | null; uploaded_by_name: string | null; created_at: Date }>;
    return rows.map((r) => ({ id: r.id, filename: r.filename, sizeBytes: Number(r.size_bytes),
      contentType: r.content_type, uploadedByName: r.uploaded_by_name, createdAt: new Date(r.created_at).toISOString() }));
  }

  async docDownloadLedger(projectId: number, cid: number, docId: number): Promise<DocDownload> {
    await this.requireEntry(projectId, cid);
    return this.docDownload(cid, docId);
  }

  async docDownloadEntry(cid: number, actor: SessionUser, docId: number): Promise<DocDownload> {
    const own = (await this.ds.query('SELECT id FROM customizations WHERE id = $1 AND created_by = $2', [
      cid, actor.id,   // $1=cid(params[0])、$2=actor.id(params[1])
    ])) as unknown[];
    if (!own[0]) throw new NotFoundException('定制条目不存在');
    return this.docDownload(cid, docId);
  }

  /** 单行取回 + 开流；size 用 stat 实测值（Content-Length 以盘为准） */
  private async docDownload(cid: number, docId: number): Promise<DocDownload> {
    // $1=docId(params[0])、$2=cid(params[1])
    const rows = (await this.ds.query(
      'SELECT filename, content_type, storage_key FROM customization_docs WHERE id = $1 AND customization_id = $2',
      [docId, cid],
    )) as Array<{ filename: string; content_type: string | null; storage_key: string }>;
    if (!rows[0]) throw new NotFoundException('文档不存在');
    const file = await this.storage.openDownload(rows[0].storage_key);
    return { filename: rows[0].filename, contentType: rows[0].content_type, sizeBytes: file.size, stream: file.stream };
  }

  /** 单删：事务删行+审计 → 提交后 best-effort unlink（失败仅 log，清扫兜底——spec ④）；写面停用 409 */
  async docDeleteLedger(projectId: number, cid: number, docId: number, actor: SessionUser): Promise<void> {
    await this.assertWritable(projectId);
    await this.requireEntry(projectId, cid);
    await this.docDelete(cid, docId, projectId, null, actor);
  }

  async docDeleteEntry(cid: number, actor: SessionUser, docId: number): Promise<void> {
    // $1=cid(params[0])、$2=actor.id(params[1])——归属边界 + 停用 409 + project_id 一查询收口
    //（删除无需行锁：DELETE 自身原子；fake 路由注意此查询与上传 FOR UPDATE 版仅差尾部锁子句）
    const gate = (await this.ds.query(
      `SELECT c.id, c.project_id, p.disabled_at FROM customizations c JOIN projects p ON p.id = c.project_id
       WHERE c.id = $1 AND c.created_by = $2`,
      [cid, actor.id],
    )) as Array<{ id: number; project_id: number; disabled_at: Date | null }>;
    if (!gate[0]) throw new NotFoundException('定制条目不存在');
    if (gate[0].disabled_at) throw new ConflictException('项目已停用，无法维护定制台账；请先恢复');
    await this.docDelete(cid, docId, gate[0].project_id, 'entry', actor);
  }

  private async docDelete(cid: number, docId: number, projectId: number, via: 'entry' | null, actor: SessionUser): Promise<void> {
    const key = await this.ds.transaction(async (mgr) => {
      // DELETE 参数序：$1=docId(params[0])、$2=cid(params[1])
      const rows = (await mgr.query(
        'DELETE FROM customization_docs WHERE id = $1 AND customization_id = $2 RETURNING filename, size_bytes, storage_key',
        [docId, cid],
      )) as Array<{ filename: string; size_bytes: string | number; storage_key: string }>;
      if (!rows[0]) throw new NotFoundException('文档不存在');
      await writeAudit(mgr, projectId, 'customization', 'ok', {
        action: 'doc-delete',
        ...(via ? { via } : {}),
        filename: rows[0].filename,
        bytes: Number(rows[0].size_bytes),
        actor: { id: actor.id, username: actor.username, role: actor.role },
      });
      return rows[0].storage_key;
    });
    await this.storage.discard(this.storage.absOf(key)).catch((e) => {
      this.logger.warn(`docDelete 物理文件删除失败（清扫兜底）key=${key}：${(e as Error).message}`);
    });
  }
```

export 接口（文件头部 interface 区）：

```ts
/** 下载产物：controller 设置头后包 StreamableFile（design §4.1） */
export interface DocDownload { filename: string; contentType: string | null; sizeBytes: number; stream: Readable }
```

注意：fake 路由核对——录入面读闸（`SELECT id FROM customizations WHERE id = $1 AND created_by = $2`，无 JOIN）与 `docDeleteEntry` 的 JOIN 查询文本不同，不会互相误路由；`docDeleteEntry` 的 JOIN 与上传闸门只差尾部 `FOR UPDATE OF c`，fake 里录入面 FOR UPDATE 路由含 `FOR UPDATE OF c` 判定即可区分。

- [x] **Step 5.4: 跑测试确认通过**

Run: `pnpm test:unit -- customizations-docs`
Expected: PASS（上传 7 + 读删 7）。

Run: `pnpm build` → Expected: 通过。

- [x] **Step 5.5: Commit**

```bash
git add apps/api/src/customizations/
git commit -m "feat(api): docs 读面与删除——列表 join users、下载 410+流式、事务删除+审计后 best-effort unlink" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 6: 孤儿清扫（五道闸 + 启动惰性扫 + admin 手动端点）

**Files:**
- Modify: `apps/api/src/customizations/doc-storage.service.ts`（追加 `SweepReport` + `sweep()`）
- Modify: `apps/api/src/customizations/customizations.service.ts`（追加 `sweepOrphanDocs()`）
- Create: `apps/api/src/customizations/uploads-admin.controller.ts`（`POST /admin/uploads/sweep`）
- Modify: `apps/api/src/customizations/customizations.module.ts`（`OnApplicationBootstrap` 惰性扫 + 注册 controller）
- Modify: `apps/api/src/customizations/doc-storage.service.spec.ts`（追加清扫用例）

**Interfaces:**
- Produces:
  - `SweepReport = { running: boolean; scannedFiles: number; deletedFiles: number; deletedBytes: number; prunedDirs: number; stoppedEarly: boolean; stagingCleaned: number }`（doc-storage 导出；controller 返回体）
  - `DocStorageService.sweep(knownKeys: Iterable<string>): Promise<SweepReport>`
  - `CustomizationsService.sweepOrphanDocs(): Promise<SweepReport>`（查全量 storage_key → sweep；启动扫与手动端点共用）

- [x] **Step 6.1: 写失败测试（追加到 `doc-storage.service.spec.ts`）**

```ts
import { symlinkSync, utimesSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';

describe('sweep：五道闸 + staging 附带清理（design §7）', () => {
  const key = (pid: number, cid: number, name: string) => `customizations/${pid}/${cid}/${name}`;
  const put = (rel: string, bytes = 4): string => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, Buffer.alloc(bytes, 0x41));
    return abs;
  };
  it('盘无行删、行有盘留、子树外诱饵不删、空目录修剪、customizations/ 本身保留', async () => {
    const keep = put(key(1, 10, 'keep.docx'));
    const gone = put(key(1, 10, 'gone.docx'));
    const deep = put(key(1, 11, 'x' , 0) + '.txt');   // 另一空目录分支
    put('loose.bin');                                  // 子树外诱饵（root 直下）
    const report = await svc.sweep(new Set([key(1, 10, 'keep.docx')]));
    expect(existsSync(keep)).toBe(true);
    expect(existsSync(gone)).toBe(false);
    expect(existsSync(join(root, 'loose.bin'))).toBe(true);   // 不越 customizations/ 子树
    expect(existsSync(deep)).toBe(false);
    expect(report.deletedFiles).toBe(2);
    expect(report.prunedDirs).toBe(2);                  // customizations/1/10 与 /1/11（1 与 customizations 本身保留）
    expect(existsSync(join(root, 'customizations'))).toBe(true);
    expect(existsSync(join(root, 'customizations', '1'))).toBe(false);
  });
  it('符号链接：不跟随、不删（lstat 非 regular file 跳过）', async () => {
    const target = put(key(2, 20, 'real.docx'));
    mkdirSync(join(root, key(2, 21)), { recursive: true });
    symlinkSync(target, join(root, key(2, 21), 'link.docx'));
    const report = await svc.sweep(new Set([key(2, 20, 'real.docx')]));
    expect(existsSync(join(root, key(2, 21, 'link.docx'))).toString()).toBe('true');   // 链接仍在
    expect(report.deletedFiles).toBe(0);
  });
  it('保险丝：孤儿满 1000 停（stoppedEarly），删满 1000 个', async () => {
    const dir = join(root, 'customizations', '3');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 1001; i += 1) writeFileSync(join(dir, `o${i}.txt`), 'x');
    const report = await svc.sweep(new Set());
    expect(report.deletedFiles).toBe(1000);
    expect(report.stoppedEarly).toBe(true);
    expect(readdirSync(dir).length).toBe(1);   // 第 1001 个留着，下轮再扫
  }, 120_000);
  it('互斥：清扫中重复触发直接返回 running', async () => {
    const slow = new (class extends DocStorageService {
      public async sweepSlow(): Promise<void> { /* 占位 */ }
    })(root);
    void slow;
    // 用真互斥验证：sweep 里 sweeping 标志在同步收集阶段已置位——用未 await 的首轮 + 立即二轮
    mkdirSync(join(root, 'customizations', '4'), { recursive: true });
    writeFileSync(join(root, 'customizations', '4', 'a.txt'), 'x');
    const first = svc.sweep(new Set());
    const second = await svc.sweep(new Set());
    expect(second.running).toBe(true);
    expect((await first).running).toBe(false);
  });
  it('.staging 附带清理：仅删 mtime > 24h 的残留，在传新文件不删', async () => {
    mkdirSync(join(root, '.staging'), { recursive: true });
    const fresh = join(root, '.staging', 'fresh');
    const stale = join(root, '.staging', 'stale');
    writeFileSync(fresh, 'x');
    writeFileSync(stale, 'x');
    utimesSync(stale, new Date(Date.now() - 25 * 3600_000), new Date(Date.now() - 25 * 3600_000));
    const report = await svc.sweep(new Set());
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(stale)).toBe(false);
    expect(report.stagingCleaned).toBe(1);
  });
});
```

（`dirname` 需在文件顶部 import；用例间共用同一 `root`，每个用例自建独立子树避免互踩。保险丝用例造 1001 个小文件，tmp 上约数秒，`testTimeout` 提到 120s。）

- [x] **Step 6.2: 跑测试确认失败**

Run: `pnpm test:unit -- doc-storage`
Expected: FAIL——`sweep` 不存在。

- [x] **Step 6.3: 实现 `sweep()`（`doc-storage.service.ts`）**

```ts
import { existsSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { relative } from 'node:path';

/** 清扫回报（不写审计——平台运维动作，回报即结果，design §7） */
export interface SweepReport {
  running: boolean;        // true = 已有清扫在进行，本次未执行（互斥闸）
  scannedFiles: number;
  deletedFiles: number;
  deletedBytes: number;
  prunedDirs: number;
  stoppedEarly: boolean;   // 保险丝：单次删除满 1000 停（防 DB 抖动读空集合误判全删）
  stagingCleaned: number;  // .staging 中 mtime > 24h 的残留清理数
}

const SWEEP_FUSE = 1000;
const SWEEP_STAGING_TTL_MS = 24 * 3600_000;
```

DocStorageService 追加字段与方法：

```ts
  private sweeping = false;

  /** 孤儿清扫（design §7 五道闸）：仅扫 customizations/ 子树（.staging 与根外不在范围——在传文件
   *  天然不可见）；lstat 非 regular file 一律跳过（符号链接不跟随、不删）；先收集后删除；自底向上
   *  修剪空目录（customizations/ 本身保留）；保险丝 1000；进程内互斥。行无盘不动库（镜像规则）。 */
  async sweep(knownKeys: Iterable<string>): Promise<SweepReport> {
    if (this.sweeping) {
      return { running: true, scannedFiles: 0, deletedFiles: 0, deletedBytes: 0, prunedDirs: 0, stoppedEarly: false, stagingCleaned: 0 };
    }
    this.sweeping = true;
    try {
      const keys = new Set(knownKeys);
      const custRoot = join(this.root, 'customizations');
      const orphans: Array<{ abs: string; size: number }> = [];
      let scanned = 0;
      const walk = (dir: string): void => {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          const abs = join(dir, ent.name);
          const st = lstatSync(abs);   // lstat：符号链接自身，不跟随
          if (st.isDirectory()) walk(abs);
          else if (st.isFile()) {
            scanned += 1;
            const rel = relative(custRoot, abs).split(sep).join('/');
            if (!keys.has(rel)) orphans.push({ abs, size: st.size });
          }
          // 其余（符号链接/FIFO 等）跳过：不删
        }
      };
      if (existsSync(custRoot)) walk(custRoot);
      const stoppedEarly = orphans.length > SWEEP_FUSE;
      const victims = stoppedEarly ? orphans.slice(0, SWEEP_FUSE) : orphans;
      let deletedFiles = 0;
      let deletedBytes = 0;
      for (const v of victims) {
        unlinkSync(v.abs);
        deletedFiles += 1;
        deletedBytes += v.size;
      }
      let prunedDirs = 0;
      const prune = (dir: string): void => {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          if (ent.isDirectory()) prune(join(dir, ent.name));
        }
        if (dir !== custRoot && readdirSync(dir).length === 0) {
          rmdirSync(dir);
          prunedDirs += 1;
        }
      };
      if (existsSync(custRoot)) prune(custRoot);
      let stagingCleaned = 0;
      const staging = join(this.root, '.staging');
      if (existsSync(staging)) {
        const cutoff = Date.now() - SWEEP_STAGING_TTL_MS;
        for (const ent of readdirSync(staging, { withFileTypes: true })) {
          if (!ent.isFile()) continue;
          const abs = join(staging, ent.name);
          if (lstatSync(abs).mtimeMs < cutoff) {
            unlinkSync(abs);
            stagingCleaned += 1;
          }
        }
      }
      return { running: false, scannedFiles: scanned, deletedFiles, deletedBytes, prunedDirs, stoppedEarly, stagingCleaned };
    } finally {
      this.sweeping = false;
    }
  }
```

- [x] **Step 6.4: service 编排 + 启动扫 + admin 端点**

`customizations.service.ts` 追加：

```ts
  /** 孤儿清扫编排：全量 storage_key → DocStorage.sweep。启动惰性扫（CustomizationsModule
   *  onApplicationBootstrap）与 admin 手动端点共用；不写审计（design §7）。 */
  async sweepOrphanDocs(): Promise<SweepReport> {
    const rows = (await this.ds.query('SELECT storage_key FROM customization_docs')) as Array<{ storage_key: string }>;
    return this.storage.sweep(rows.map((r) => r.storage_key));
  }
```

（import `type { SweepReport }` 自 doc-storage。）

新建 `uploads-admin.controller.ts`：

```ts
import { Controller, Post } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { CustomizationsService } from './customizations.service';
import type { SweepReport } from './doc-storage.service';

/** uploads 运维面（design §6）：admin 手动触发孤儿清扫。启动时 CustomizationsModule 已惰性扫过一次
 *  （不阻塞 listen）；本端点供管理员按需重扫/查看回报。不写审计——回报即结果。 */
@Controller('admin/uploads')
@Roles('admin')
export class UploadsAdminController {
  constructor(private readonly svc: CustomizationsService) {}

  @Post('sweep')
  sweep(): Promise<SweepReport> {
    return this.svc.sweepOrphanDocs();
  }
}
```

`customizations.module.ts` 整体改为：

```ts
import { Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { CustomizationsController } from './customizations.controller';
import { CustomizationsService } from './customizations.service';
import { DocStorageService } from './doc-storage.service';
import { UploadsAdminController } from './uploads-admin.controller';

/** 定制台账域：条目 CRUD + CSV 行导入 + 修订关联维护 + 平台上传件（customization-docs）。
 *  零 worker 交互，纯平台库读写。启动惰性孤儿清扫（module 生命周期钩子，main.ts 不动）：
 *  不阻塞 listen，失败仅 log（design §7）。 */
@Module({
  imports: [DbModule],
  controllers: [CustomizationsController, UploadsAdminController],
  providers: [CustomizationsService, DocStorageService],
  exports: [CustomizationsService],   // customization-entry 跨模块注入（design 决策 4：委托而非复制）
})
export class CustomizationsModule implements OnApplicationBootstrap {
  private readonly logger = new Logger(CustomizationsModule.name);
  constructor(private readonly svc: CustomizationsService) {}

  onApplicationBootstrap(): void {
    void this.svc.sweepOrphanDocs()
      .then((r) => this.logger.log(`上传件清扫：scanned=${r.scannedFiles} deleted=${r.deletedFiles} prunedDirs=${r.prunedDirs} stagingCleaned=${r.stagingCleaned}${r.stoppedEarly ? '（保险丝触发，下轮继续）' : ''}`))
      .catch((e) => this.logger.warn(`上传件清扫失败（下轮再试）：${(e as Error).message}`));
  }
}
```

（Nest 对 module 类实例化时支持注入与生命周期钩子；若与既有 DI 组合在运行期报错，退回方案 = 新增 `SweepStartupService implements OnApplicationBootstrap` provider 承接同一段逻辑——语义等价，取可运行者并在提交信息注明。）

- [x] **Step 6.5: 跑测试确认通过**

Run: `pnpm test:unit -- doc-storage && pnpm test:unit -- customizations-docs`
Expected: PASS（清扫 5 用例 + 既有全绿）。

Run: `pnpm build` → Expected: 通过。

- [x] **Step 6.6: Commit**

```bash
git add apps/api/src/customizations/
git commit -m "feat(api): 上传件孤儿清扫——五道闸(子树/链接/顺序+修剪/保险丝1000/互斥)+staging 24h 清理+启动惰性扫+admin 端点" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 3 组：API 端点

### Task 7: 台账面四端点（multipart 拦截栈 + 异常过滤器 + 路由挂点）

**Files:**
- Create: `apps/api/src/types/multer.d.ts`（本地最小模块声明——multer 2.0.2 无自带类型且仓库未装 @types/multer，已实证 `node_modules/.pnpm/multer@2.0.2` 无 .d.ts；skipLibCheck=true 使 @nestjs/platform-express 的 d.ts 引用退化为 any，本声明补齐我们用到的那部分）
- Create: `apps/api/src/customizations/doc-upload-http.ts`（FileInterceptor 选项 + fileFilter + StagedUpload 构造）
- Create: `apps/api/src/customizations/file-upload-exception.filter.ts`（multer 错误映射中文 400）
- Modify: `apps/api/src/customizations/customizations.controller.ts`（追加 docs 四端点）

**Interfaces:**
- Consumes: Task 3 `resolveUploadRoot`、Task 4/5 service 方法族、Task 2 常量、`@nestjs/platform-express` 的 `FileInterceptor`。
- Produces（Task 8 复用，名字逐字）:
  - `docUploadInterceptorOptions`（FileInterceptor 第二参：diskStorage 到 `.staging/`、limits、fileFilter）
  - `toStaged(file: MulterFile): StagedUpload`
  - `FileUploadExceptionFilter`
  - `MulterFile`（类型，来自本声明）

- [x] **Step 7.1: multer 本地类型声明（Design §12 裁决：本地最小接口是主线，不装依赖；若团队后续装 `@types/multer` 则删除本文件）**

`apps/api/src/types/multer.d.ts`：

```ts
/** 本地最小 multer 模块声明（design §12）：multer 2.0.2 无自带类型、仓库未装 @types/multer
 *  （pnpm store 实证）。只声明本域用到的形状——diskStorage 回调与磁盘暂存后的文件对象。
 *  若未来安装 @types/multer，删除本文件（两处声明并存会冲突）。 */
declare module 'multer' {
  export interface MulterFile {
    fieldname: string;
    originalname: string;
    encoding: string;
    mimetype: string;
    size: number;
    destination: string;
    filename: string;
    path: string;
    buffer?: Buffer;
  }
  export interface DiskStorageOptions {
    destination: string | ((req: unknown, file: MulterFile, cb: (err: Error | null, destination: string) => void) => void);
    filename: (req: unknown, file: MulterFile, cb: (err: Error | null, filename: string) => void) => void;
  }
  export function diskStorage(options: DiskStorageOptions): unknown;
}
```

（确认 `apps/api/tsconfig.json` 的 include 覆盖 `src/types/**`；若不含则在 include 数组补 `"src/types/**/*"`。）

- [x] **Step 7.2: HTTP 上传管道件 `doc-upload-http.ts`**

```ts
import { BadRequestException } from '@nestjs/common';
import { diskStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DOC_EXT_WHITELIST, DOC_MAX_FILE_BYTES } from '@kb/shared';
import type { MulterFile } from 'multer';
import { resolveUploadRoot } from './doc-storage.service';
import type { StagedUpload } from './customizations.service';

/** 后缀白名单（小写比较）：在请求体流入前拒绝——零磁盘写入（design §2 ①）。
 *  service 侧 precheckUpload 会再查一遍（独立可测的纵深）。 */
export function whitelistFileFilter(
  _req: unknown,
  file: { originalname?: string },
  cb: (err: Error | null, accept?: boolean) => void,
): void {
  const i = (file.originalname ?? '').lastIndexOf('.');
  const ext = i >= 0 ? file.originalname!.slice(i + 1).toLowerCase() : '';
  if ((DOC_EXT_WHITELIST as readonly string[]).includes(ext)) cb(null, true);
  else cb(new BadRequestException('不支持的文件类型，仅允许办公文档与常用归档格式'));
}

/** FileInterceptor 选项（design §2 ①）：diskStorage 落 `.staging/<uuid>`（无扩展名，最终键 service 拼装）；
 *  destination 回调每次上传惰性 ensure 目录并实时读 env——装饰期不求值 root。 */
export const docUploadInterceptorOptions = {
  storage: diskStorage({
    destination: (_req: unknown, _file: MulterFile, cb: (err: Error | null, dir: string) => void) => {
      const dir = join(resolveUploadRoot(), '.staging');
      mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req: unknown, _file: MulterFile, cb: (err: Error | null, name: string) => void) => {
      cb(null, randomUUID());
    },
  }),
  limits: { fileSize: DOC_MAX_FILE_BYTES, files: 1 },
  fileFilter: whitelistFileFilter,
};

/** multer 落盘对象 → service 的 StagedUpload */
export function toStaged(file: MulterFile): StagedUpload {
  return { path: file.path, originalname: file.originalname, mimetype: file.mimetype, size: file.size };
}
```

`file-upload-exception.filter.ts`：

```ts
import { ArgumentsHost, BadRequestException, Catch, ExceptionFilter } from '@nestjs/common';

/** multer 错误映射（design §2.1）：Nest 默认把 MulterError 映 413 英文，spec 要求中文 400。
 *  按 `code` 前缀鸭子判定（multer 无类型，不 import MulterError）；其余异常原样 rethrow
 *  给默认过滤链——本 filter 不改任何既有异常语义（service 的 404/409/400 照旧）。 */
@Catch()
export class FileUploadExceptionFilter implements ExceptionFilter {
  catch(err: unknown, _host: ArgumentsHost): void {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'LIMIT_FILE_SIZE') throw new BadRequestException('单个文件不能超过 50MB');
    if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') {
      throw new BadRequestException('一次只能上传一个文件');
    }
    throw err;
  }
}
```

- [x] **Step 7.3: controller 四端点（`customizations.controller.ts` 追加，放既有方法之后）**

import 补：

```ts
import { UploadedFile, UseFilters, UseInterceptors, StreamableFile, Res } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type { MulterFile } from 'multer';
import { createReadStream } from 'node:fs';
import type { CustomizationDocView } from '@kb/shared';
import { docUploadInterceptorOptions, toStaged } from './doc-upload-http';
import { FileUploadExceptionFilter } from './file-upload-exception.filter';
import { contentDispositionValue } from './doc-storage.service';
```

（`Controller/Delete/Get/HttpCode/HttpStatus/Param/ParseIntPipe/Post/Req/UseGuards/Body` 里缺的并入既有 import；`CustomizationsService` 的 import 补 `type DocDownload`。）

类内追加（路由形态与既有 `:cid` 段无捕获冲突——docs 路径多一段静态 `docs`，且 `revisions`/`docs` 静态段互斥；仍按「静态段优先显式声明」惯例集中放在尾部并注释）：

```ts
  // ---------- customization-docs：台账面四动作（design §6）。写端点 = assertWritable 语义由
  //  service 事务内闸门承担（404 同形/409 停用）；GET 不闸停用。路由多一段静态 docs，与既有
  //  :cid 参数路由无捕获冲突（import 同款静态段优先保险）。 ----------

  @Post(':id/customizations/:cid/docs')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @UseFilters(FileUploadExceptionFilter)
  @UseInterceptors(FileInterceptor('file', docUploadInterceptorOptions))
  uploadDoc(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @UploadedFile() file: MulterFile,
    @Req() req: Request,
  ): Promise<CustomizationDocView> {
    if (!file) throw new BadRequestException('必须提供 file 文件字段');
    return this.svc.docUploadLedger(id, cid, toStaged(file), req.user as SessionUser);
  }

  @Get(':id/customizations/:cid/docs')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  listDocs(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
  ): Promise<CustomizationDocView[]> {
    return this.svc.docListLedger(id, cid);
  }

  /** 流式下载：@Res({passthrough:true}) 手动头 + StreamableFile（框架仍处理异常，QA SSE 先例的贴合同款）。
   *  中文文件名走 RFC 5987（design §4.1）；盘缺 410 由 service 抛出。 */
  @Get(':id/customizations/:cid/docs/:docId/download')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  async downloadDoc(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const d: DocDownload = await this.svc.docDownloadLedger(id, cid, docId);
    res.set({
      'Content-Type': d.contentType ?? 'application/octet-stream',
      'Content-Length': String(d.sizeBytes),
      'Content-Disposition': contentDispositionValue(d.filename),
    });
    return new StreamableFile(d.stream);
  }

  @Delete(':id/customizations/:cid/docs/:docId')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  removeDoc(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Req() req: Request,
  ): Promise<void> {
    return this.svc.docDeleteLedger(id, cid, docId, req.user as SessionUser);
  }
```

（`BadRequestException` 并入 @nestjs/common import；`DocDownload` 是 type-only。）

- [x] **Step 7.4: 验证**

Run: `pnpm build`
Expected: 通过（multer 声明生效；若报 `declare module 'multer'` 与某传递 d.ts 冲突，检查是否已装 @types/multer 并按 Step 7.1 注释处理）。

Run: `pnpm test:unit -- customizations && pnpm test:unit -- customizations-docs`
Expected: 全绿（controller 挂点不改 service 语义）。

- [x] **Step 7.5: Commit**

```bash
git add apps/api/src/types/multer.d.ts apps/api/src/customizations/
git commit -m "feat(api): 台账面 docs 四端点——multipart 拦截栈(staging/limits/fileFilter)+multer 错误中文 400+流式下载头" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 8: 录入员面四端点（created_by 边界 + 声明在 :cid 参数路由之前）

**Files:**
- Modify: `apps/api/src/customization-entry/customization-entry.controller.ts`（四端点，声明在 `PUT :cid` 之前）
- Modify: `apps/api/src/customization-entry/customization-entry.service.ts`（薄委托四方法）

**Interfaces:**
- Consumes: Task 7 `docUploadInterceptorOptions`/`toStaged`/`FileUploadExceptionFilter`/`MulterFile`；Task 4/5 `CustomizationsService.doc*Entry`。
- Produces: HTTP 面 `/customizations/entries/:cid/docs` 四路由（Task 10/12 web 消费）；service 委托方法 `docUpload/docList/docDownload/docDelete`。

- [x] **Step 8.1: service 薄委托（`customization-entry.service.ts` 追加；同 create→createAs 先例：边界在台账 service 的闸门查询里，不复制）**

```ts
  // ---------- customization-docs：薄委托（created_by 边界/停用 409/审计 via:'entry' 全在台账 service）----------
  docUpload(cid: number, staged: StagedUpload, actor: SessionUser): Promise<CustomizationDocView> {
    return this.ledger.docUploadEntry(cid, staged, actor);
  }
  docList(cid: number, actor: SessionUser): Promise<CustomizationDocView[]> {
    return this.ledger.docListEntry(cid, actor);
  }
  docDownload(cid: number, actor: SessionUser, docId: number): Promise<DocDownload> {
    return this.ledger.docDownloadEntry(cid, actor, docId);
  }
  docDelete(cid: number, actor: SessionUser, docId: number): Promise<void> {
    return this.ledger.docDeleteEntry(cid, actor, docId);
  }
```

（import 补 `type { CustomizationDocView }` 自 @kb/shared、`type { StagedUpload, DocDownload }` 自 customizations.service。）

- [x] **Step 8.2: controller 四端点（`customization-entry.controller.ts`；`entries/:cid/docs` 四路由声明在 `PUT :cid` 之前——import 同款静态段优先显式保险，Design §6）**

import 补：

```ts
import { Delete, StreamableFile, UploadedFile, UseFilters, UseInterceptors, Res, BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type { MulterFile } from 'multer';
import type { CustomizationDocView } from '@kb/shared';
import { docUploadInterceptorOptions, toStaged } from '../customizations/doc-upload-http';
import { FileUploadExceptionFilter } from '../customizations/file-upload-exception.filter';
import { contentDispositionValue } from '../customizations/doc-storage.service';
```

`mine` 之后、`PUT :cid` 之前插入：

```ts
  // ---------- customization-docs：录入员面四动作（design §6）。边界 = created_by=当前用户
  //  否则 404 同形「定制条目不存在」（防枚举）；停用 409；GET 不闸停用。
  //  路由声明在 :cid 参数路由（PUT :cid）之前——静态段优先的显式保险（import 同款）。 ----------

  @Post('entries/:cid/docs')
  @UseFilters(FileUploadExceptionFilter)
  @UseInterceptors(FileInterceptor('file', docUploadInterceptorOptions))
  uploadDoc(
    @Param('cid', ParseIntPipe) cid: number,
    @UploadedFile() file: MulterFile,
    @Req() req: Request,
  ): Promise<CustomizationDocView> {
    if (!file) throw new BadRequestException('必须提供 file 文件字段');
    return this.svc.docUpload(cid, toStaged(file), req.user as SessionUser);
  }

  @Get('entries/:cid/docs')
  listDocs(@Param('cid', ParseIntPipe) cid: number, @Req() req: Request): Promise<CustomizationDocView[]> {
    return this.svc.docList(cid, req.user as SessionUser);
  }

  @Get('entries/:cid/docs/:docId/download')
  async downloadDoc(
    @Param('cid', ParseIntPipe) cid: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const d = await this.svc.docDownload(cid, req.user as SessionUser, docId);
    res.set({
      'Content-Type': d.contentType ?? 'application/octet-stream',
      'Content-Length': String(d.sizeBytes),
      'Content-Disposition': contentDispositionValue(d.filename),
    });
    return new StreamableFile(d.stream);
  }

  @Delete('entries/:cid/docs/:docId')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeDoc(
    @Param('cid', ParseIntPipe) cid: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Req() req: Request,
  ): Promise<void> {
    return this.svc.docDelete(cid, req.user as SessionUser, docId);
  }
```

（`HttpCode/HttpStatus` 并入既有 import。）

- [x] **Step 8.3: 验证**

Run: `pnpm build && pnpm test:unit -- customization-entry && pnpm test:unit -- customizations-docs`
Expected: 全绿（委托不改语义；既有 entry spec 的 ledger mock 不受影响——新方法不进 mock 断言面）。

- [x] **Step 8.4: Commit**

```bash
git add apps/api/src/customization-entry/
git commit -m "feat(api): 录入员面 docs 四端点——entries/:cid/docs + created_by 边界 404 同形（声明在 :cid 参数路由前）" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 9: service 单测矩阵补全（tasks 3.3 收口）

**Files:**
- Modify: `apps/api/src/customizations/customizations-docs.service.spec.ts`（补边界矩阵）
- Modify: `apps/api/src/customizations/customizations.service.spec.ts`（既有 list 断言补 docsCount 投影——若 Step 4.4 已补则跳过）

**Interfaces:**
- Consumes: Task 4 的 fake 与夹具、Task 5 方法族。
- Produces: 全绿的单测矩阵（Verify 阶段与 Task 16 的证据基础）。

- [x] **Step 9.1: 追加矩阵用例（fake 复用 Task 4 的 makeDs/stageDocx/exists）**

```ts
describe('边界矩阵补全（tasks 3.3）', () => {
  it('大小写后缀 .PDF → 落键小写 .pdf 且魔数按 pdf 校验', async () => {
    const d = makeDs();
    mkdirSync(join(root, '.staging'), { recursive: true });
    const p = join(root, '.staging', randomUUID());
    writeFileSync(p, Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(20, 0x41)]));
    const view = await new CustomizationsService(d as never, storage)
      .docUploadLedger(3, 42, { path: p, originalname: '报告.PDF', mimetype: 'application/pdf', size: 25 }, ledgerActor);
    expect(view.filename).toBe('报告.PDF');                       // 展示名保留原大小写
    expect(d.docs[0].storage_key).toMatch(/\.pdf$/);              // 键后缀小写化
  });
  it('台账面跨项目 cid → 404 同形「定制条目不存在」+ 零写', async () => {
    const d = makeDs();
    const staged = stageDocx();
    await expect(new CustomizationsService(d as never, storage).docUploadLedger(999, 42, staged, ledgerActor))
      .rejects.toMatchObject({ message: '定制条目不存在' });
    expect(exists(staged.path)).toBe(false);
  });
  it('白名单外后缀（service 纵深）：400 + 回收 + 零插库', async () => {
    const d = makeDs();
    mkdirSync(join(root, '.staging'), { recursive: true });
    const p = join(root, '.staging', randomUUID());
    writeFileSync(p, Buffer.from('MZ exe payload'));
    await expect(new CustomizationsService(d as never, storage)
      .docUploadLedger(3, 42, { path: p, originalname: 'tool.exe', mimetype: 'x', size: 13 }, ledgerActor))
      .rejects.toMatchObject({ message: '不支持的文件类型，仅允许办公文档与常用归档格式' });
    expect(exists(p)).toBe(false);
    expect(d.docs).toHaveLength(0);
  });
  it('空文件 → 400「不能上传空文件」；>50MB → 400「单个文件不能超过 50MB」（precheck 纵深）', async () => {
    const svc = new CustomizationsService(makeDs() as never, storage);
    await expect(svc.docUploadLedger(3, 42, { path: '/nonexistent-ok', originalname: 'a.txt', mimetype: 't', size: 0 }, ledgerActor))
      .rejects.toMatchObject({ message: '不能上传空文件' });
    await expect(svc.docUploadLedger(3, 42, { path: '/nonexistent-ok', originalname: 'a.txt', mimetype: 't', size: 50 * 1024 * 1024 + 1 }, ledgerActor))
      .rejects.toMatchObject({ message: '单个文件不能超过 50MB' });
  });
  it('同名文件两个条目各自上传：键位互不覆盖（同号多变体隔离，spec ①）', async () => {
    const d = makeDs({ entries: [{ id: 42, project_id: 3, created_by: null }, { id: 43, project_id: 3, created_by: null }] });
    const svc = new CustomizationsService(d as never, storage);
    await svc.docUploadLedger(3, 42, stageDocx('定制需求文档.docx'), ledgerActor);
    await svc.docUploadLedger(3, 43, stageDocx('定制需求文档.docx'), ledgerActor);
    expect(d.docs).toHaveLength(2);
    expect(d.docs[0].storage_key).not.toBe(d.docs[1].storage_key);
    expect(d.docs.map((x) => x.storage_key).every((k) => exists(storage.absOf(k)))).toBe(true);
  });
  it('录入面删除审计带 via:entry；台账面删除无 via 键（白名单严格相等已在 Task 5 钉）', async () => {
    const d = makeDs({ docs: [{ id: 7, customization_id: 42, filename: 'x.txt', storage_key: 'customizations/3/42/e.txt',
      size_bytes: 3, content_type: null, sha256: 'a'.repeat(64), uploaded_by: 9, created_at: new Date() }] });
    await new CustomizationsService(d as never, storage).docDeleteEntry(42, actor, 7);
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'bytes', 'filename', 'via']);
  });
});
```

- [x] **Step 9.2: docsCount 投影回归（`customizations.service.spec.ts`）**

既有 list/loadViews 断言若未覆盖 `docFiles`，补一例：fake 的 `startsWith('SELECT c.id, c.custom_id')` 路由返回行带 `docs_count: 2` → `list()[0].docFiles === 2`；不带 → `0`。（fake 行已是动态 map，可直接在 makeDs 的 entries fake 行加 `docs_count` 字段后断言。）

- [x] **Step 9.3: 全量回归**

Run: `pnpm test:unit`
Expected: 全仓单测全绿（既有 1400+ 用例无回归；新增 doc-storage / customizations-docs / 矩阵用例全过）。

Run: `pnpm build` → Expected: 通过。

- [x] **Step 9.4: Commit**

```bash
git add apps/api/src/customizations/
git commit -m "test(api): docs 单测矩阵收口——大小写后缀/跨项目 404/纵深拒绝/同号多变体隔离/via 区分/docsCount 投影" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 4 组：Web

### Task 10: api.ts 上传件类型与请求函数 + doc-file 工具

**Files:**
- Modify: `apps/web/src/api.ts`（CustomizationView 增 `docFiles`；上传件类型与 4 个请求函数）
- Create: `apps/web/src/views/doc-file.ts`（DOC_ACCEPT / formatBytes / saveBlob）
- Modify: 既有 `CustomizationView` 形状的字面量夹具（补 `docFiles: 0`）

**Interfaces:**
- Consumes: Task 2 `CustomizationDocView`、`DOC_EXT_WHITELIST`（@kb/shared）；Task 7/8 两面 HTTP 端点。
- Produces（Task 11/12 消费，名字逐字）:
  - `type DocFace = { kind: 'ledger'; projectId: number; cid: number } | { kind: 'entry'; cid: number }`
  - `uploadCustomizationDoc(face: DocFace, file: File): Promise<CustomizationDocView>`
  - `fetchCustomizationDocs(face: DocFace): Promise<CustomizationDocView[]>`
  - `fetchCustomizationDocBlob(face: DocFace, docId: number): Promise<Blob>`
  - `deleteCustomizationDoc(face: DocFace, docId: number): Promise<void>`
  - `CustomizationView.docFiles: number`（磁贴双空口径的数据来源）
  - `DOC_ACCEPT: string`、`formatBytes(n: number): string`、`saveBlob(blob: Blob, filename: string): void`

- [x] **Step 10.1: api.ts 追加（放 customizations 区块尾部、录入员面区块之后）**

文件头部已 `import type { CustomizationStatus } from '@kb/shared'` 的地方扩为 `import type { CustomizationDocView, CustomizationStatus } from '@kb/shared'`；`CustomizationView` 的 `docLinks: CustomizationDocLink[];` 行后插一行：

```ts
  /** 平台上传件数（服务端 SELECT_ENTRY 的 docs_count；磁贴双空口径数据源） */
  docFiles: number;
```

区块尾部追加：

```ts
// ---------------------------------------------------------------------------
// 定制文档平台上传件（customization-docs）：台账面与录入员面共用 DocFace 形参。
// ---------------------------------------------------------------------------

/** 上传件的两张面：台账面（项目内，admin/可访问用户）与录入员面（跨项目、仅自己条目） */
export type DocFace = { kind: 'ledger'; projectId: number; cid: number } | { kind: 'entry'; cid: number };

/** 两面路径前缀（与 api 端点族一一对应） */
function docsBase(face: DocFace): string {
  return face.kind === 'ledger'
    ? `/admin/projects/${face.projectId}/customizations/${face.cid}/docs`
    : `/customizations/entries/${face.cid}/docs`;
}

export async function uploadCustomizationDoc(face: DocFace, file: File): Promise<CustomizationDocView> {
  const fd = new FormData();
  fd.append('file', file);   // 字段名与 FileInterceptor('file') 对齐；勿手设 Content-Type（浏览器自动带 multipart boundary）
  const r = await api.post<CustomizationDocView>(docsBase(face), fd, { timeout: 120_000 });   // 50MB 内网上传，放宽实例默认 30s
  return r.data;
}

export function fetchCustomizationDocs(face: DocFace): Promise<CustomizationDocView[]> {
  return api.get<CustomizationDocView[]>(docsBase(face)).then((r) => r.data);
}

/** blob 下载：中文文件名由 saveBlob 兜住；错误体也是 Blob，组件层解析中文 message */
export function fetchCustomizationDocBlob(face: DocFace, docId: number): Promise<Blob> {
  return api.get<Blob>(`${docsBase(face)}/${docId}/download`, { responseType: 'blob' }).then((r) => r.data);
}

export function deleteCustomizationDoc(face: DocFace, docId: number): Promise<void> {
  return api.delete(`${docsBase(face)}/${docId}`).then(() => undefined);
}
```

- [x] **Step 10.2: doc-file.ts（新建）**

```ts
import { DOC_EXT_WHITELIST } from '@kb/shared';

/** 上传控件 accept 值：白名单后缀 → ".doc,.docx,…"（与后端白名单同源，勿手抄清单） */
export const DOC_ACCEPT: string = DOC_EXT_WHITELIST.map((e) => `.${e}`).join(',');

/** 字节数人性化（1024 进制；一位小数内舍入——2 KB 而非 2.0 KB） */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  const r = Math.round(v * 10) / 10;
  return `${r} ${units[i]}`;
}

/** blob 落盘为指定文件名（CustomizationImportDialog.downloadTemplate 同法：objectURL → a[download] → revoke） */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
```

（saveBlob 是 5 行 DOM 粘合、与 CSV 模板下载逐字同法，不做单测——web vitest 是 node 环境无 DOM。）

- [x] **Step 10.3: 夹具补齐（类型一致性，否则 build 的 vue-tsc 报缺 docFiles）**

Run: `grep -rln "docLinks: \[\]" apps/web/src --include=*.spec.ts`
Expected: `ledger-view-model.spec.ts`、`entry-view-model.spec.ts`（及可能出现的其它 CustomizationView 形状夹具）——每处 `docLinks: []` 行后补一行 `docFiles: 0,`。

- [x] **Step 10.4: 验证**

Run: `pnpm test:unit -- ledger-view-model entry-view-model && pnpm build`
Expected: 单测全绿；build 通过（类型与夹具一致）。

- [x] **Step 10.5: Commit**

```bash
git add apps/web/src/api.ts apps/web/src/views/doc-file.ts apps/web/src/views/*.spec.ts
git commit -m "feat(web): 上传件 api 函数族(DocFace 两面)+docFiles 字段+doc-file 工具(accept/字节格式化/blob 保存)" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 11: 共享上传件组件 + 台账详情卡三形态文档区 + 磁贴双空口径

**Files:**
- Create: `apps/web/src/components/CustomizationDocsSection.vue`（三处消费方共用的上传件列表：台账详情卡 / 录入页 expand / 编辑弹窗）
- Modify: `apps/web/src/views/ledger-view-model.ts:32`（双空口径）
- Modify: `apps/web/src/views/CustomizationLedgerView.vue`（定制文档 section 加子区 + 挂组件）

**Interfaces:**
- Consumes: Task 10 全部函数与类型。
- Produces: `<CustomizationDocsSection :face="DocFace" :manageable?:boolean @changed?>`（Task 12 同款复用）；`ledgerStats` 双空语义（Task 13 断言）。

- [x] **Step 11.1: 磁贴双空口径（view-model 一行）**

`ledger-view-model.ts` 的 `if (it.docLinks.length === 0) stats.noDocs += 1;` 改为：

```ts
    /** 磁贴「无文档关联」双空口径（spec：doc_links 与平台上传件**均为空**才计入） */
    if (it.docLinks.length === 0 && it.docFiles === 0) stats.noDocs += 1;
```

- [x] **Step 11.2: CustomizationDocsSection.vue（完整文件）**

```vue
<template>
  <div class="cds">
    <div class="cds-head">
      <span class="cds-title">平台上传件<span v-if="docs.length" class="cds-n">{{ docs.length }} 个</span></span>
      <span v-if="manageable">
        <input ref="fileInputRef" type="file" :accept="DOC_ACCEPT" hidden @change="onFile" />
        <el-button size="small" type="primary" plain :loading="uploading" @click="fileInputRef?.click()">上传文件</el-button>
      </span>
    </div>
    <p v-if="loading" class="cds-hint">加载中…</p>
    <ul v-else-if="docs.length" class="cds-list">
      <li v-for="d in docs" :key="d.id">
        <span class="cds-name" :title="d.filename">{{ d.filename }}</span>
        <span class="cds-meta">{{ formatBytes(d.sizeBytes) }}<template v-if="d.uploadedByName"> · {{ d.uploadedByName }}</template> · {{ shortTime(d.createdAt) }}</span>
        <span class="cds-ops">
          <el-button link type="primary" size="small" @click="download(d)">下载</el-button>
          <el-button v-if="manageable" link type="danger" size="small" @click="remove(d)">删除</el-button>
        </span>
      </li>
    </ul>
    <p v-else class="cds-hint">暂无平台上传件{{ manageable ? '；点「上传文件」上传（单文件 ≤50MB，办公文档与常用归档格式，每条目至多 20 个）' : '' }}。</p>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  deleteCustomizationDoc, fetchCustomizationDocBlob, fetchCustomizationDocs, uploadCustomizationDoc,
  type CustomizationDocView, type DocFace,
} from '../api';
import { DOC_ACCEPT, formatBytes, saveBlob } from '../views/doc-file';

/** 上传件列表（文件名/大小/上传人/时间）+ 可管理时的上传/删除；三消费方共用。
 *  @changed 在上传/删除成功后触发——父层刷新条目列表（磁贴 docFiles 计数）。 */
const props = defineProps<{ face: DocFace; manageable?: boolean }>();
const emit = defineEmits<{ changed: [] }>();

const docs = ref<CustomizationDocView[]>([]);
const loading = ref(false);
const uploading = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);

async function load(): Promise<void> {
  loading.value = true;
  try {
    docs.value = await fetchCustomizationDocs(props.face);
  } catch (e) {
    ElMessage.error(`上传件加载失败：${errMsg(e)}`);
  } finally {
    loading.value = false;
  }
}

async function onFile(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';   // 清值允许连续选同一文件
  if (!file) return;
  uploading.value = true;
  try {
    await uploadCustomizationDoc(props.face, file);
    ElMessage.success(`已上传 ${file.name}`);
    await load();
    emit('changed');
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    uploading.value = false;
  }
}

async function download(d: CustomizationDocView): Promise<void> {
  try {
    saveBlob(await fetchCustomizationDocBlob(props.face, d.id), d.filename);
  } catch (e) {
    // responseType:'blob' 时错误响应体也是未解析的 Blob——读出中文 message 再展示（410 文案直达用户）
    ElMessage.error(`下载失败：${await blobErrMsg(e)}`);
  }
}

async function remove(d: CustomizationDocView): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除上传件「${d.filename}」（${formatBytes(d.sizeBytes)}）？`, '删除上传件',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' });
  } catch {
    return;
  }
  try {
    await deleteCustomizationDoc(props.face, d.id);
    ElMessage.success('已删除');
    await load();
    emit('changed');
  } catch (e) {
    ElMessage.error(`删除失败：${errMsg(e)}`);
  }
}

function shortTime(iso: string): string {
  return iso.slice(0, 16).replace('T', ' ');
}

function errMsg(e: unknown): string {
  return (e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误';
}

async function blobErrMsg(e: unknown): Promise<string> {
  const data = (e as { response?: { data?: unknown } }).response?.data;
  if (data instanceof Blob) {
    try {
      return JSON.parse(await data.text()).message ?? '未知错误';
    } catch {
      return '未知错误';
    }
  }
  return (data as { message?: string } | undefined)?.message ?? '未知错误';
}

onMounted(() => void load());
</script>

<style scoped>
.cds-head { display: flex; align-items: center; gap: 8px; }
.cds-title { font-size: 12.5px; font-weight: 600; }
.cds-n { font-weight: 400; color: var(--kb-text-tertiary, #909399); margin-left: 4px; }
.cds-list { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.cds-list li { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; font-size: 12px; }
.cds-name { word-break: break-all; max-width: 46%; }
.cds-meta { color: var(--kb-text-tertiary, #909399); flex: 1 1 0; min-width: 0; }
.cds-ops { margin-left: auto; display: flex; }
.cds-hint { font-size: 12px; color: var(--kb-text-tertiary, #909399); margin: 6px 0 0; line-height: 1.7; }
</style>
```

- [x] **Step 11.3: 台账详情卡挂子区（CustomizationLedgerView.vue）**

「定制文档」`<section class="d-line">` 内、`<p v-else class="d-hint">未关联文档…</p>` 之后（section 闭合标签前）插入：

```vue
              <!-- 平台上传件子区（三形态并存：路径 ref / 外链 URL / 上传件；spec「上传件三形态并存」）。
                   canManage 沿用本页既有口径（admin ∨ 项目可加载，ProjectDetailView 同款判定）——
                   不可管理时列表可见可下载、上传/删除入口不渲染。 -->
              <CustomizationDocsSection class="up-area" :face="{ kind: 'ledger', projectId, cid: selected.id }"
                :manageable="canManage" @changed="reload" />
```

script：import 区加 `import CustomizationDocsSection from '../components/CustomizationDocsSection.vue';`；style 加 `.up-area { margin-top: 10px; }`。
（磁贴计数联动：@changed → reload() 重拉列表 → `docFiles` 更新 → stats 重算。既有 doc_links 的 ul/hint 与表格「文档」列不动。）

- [x] **Step 11.4: 验证**

Run: `pnpm build && pnpm test:unit -- ledger-view-model`
Expected: build 通过；ledgerStats 既有断言（noDocs: 2，夹具已补 docFiles: 0）仍绿。

- [x] **Step 11.5: Commit**

```bash
git add apps/web/src/components/CustomizationDocsSection.vue apps/web/src/views/ledger-view-model.ts apps/web/src/views/CustomizationLedgerView.vue
git commit -m "feat(web): 台账详情卡三形态文档区(共享上传件组件)+磁贴无文档关联双空口径" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 12: 录入页「我的条目」expand 列 + 编辑弹窗 docs 区

**Files:**
- Modify: `apps/web/src/views/CustomizationEntryView.vue`（表格首列 expand）
- Modify: `apps/web/src/components/EntryFormDialog.vue`（编辑态加 docs 区）

**Interfaces:**
- Consumes: Task 11 `CustomizationDocsSection`、Task 10 `DocFace`。

- [x] **Step 12.1: 「我的条目」表格加 expand 列（CustomizationEntryView.vue）**

`<el-table :data="filtered" size="default">` 开标签后、首个业务列之前插入：

```vue
        <!-- 平台上传件（spec「录入员上传文档」）：展开行按需拉列表；录入员面天然限自己条目（服务端 created_by 闸），
             故 manageable 恒真；@changed 重拉 mine 让统计与行内数据一致 -->
        <el-table-column type="expand">
          <template #default="{ row }">
            <CustomizationDocsSection :face="{ kind: 'entry', cid: row.id }" manageable @changed="reload" />
          </template>
        </el-table-column>
```

script：import 区加 `import CustomizationDocsSection from '../components/CustomizationDocsSection.vue';`。加一行表头提示不必要——expand 箭头即入口。

- [x] **Step 12.2: 编辑弹窗加 docs 区（EntryFormDialog.vue）**

「+ 加一条文档关联」按钮之后、`</el-form>` 之前插入（新建态无条目 id，不渲染）：

```vue
      <template v-if="entry">
        <el-divider content-position="left">平台上传件（文件名 / 大小 / 上传人 / 时间）</el-divider>
        <CustomizationDocsSection :face="{ kind: 'entry', cid: entry.id }" manageable />
      </template>
```

script：import 区加 `import CustomizationDocsSection from './CustomizationDocsSection.vue';`。
（注意 memory 教训：`#footer` 模板必须是 el-dialog 直接子节点——本插入在 el-form 内部，不触碰 footer 结构。）

- [x] **Step 12.3: 验证**

Run: `pnpm build && pnpm test:unit -- entry`
Expected: build 通过；entry-view-model / api-tree 等既有用例全绿。

- [x] **Step 12.4: Commit**

```bash
git add apps/web/src/views/CustomizationEntryView.vue apps/web/src/components/EntryFormDialog.vue
git commit -m "feat(web): 录入页我的条目 expand 上传件区+编辑弹窗同款 docs 区(录入员面)" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 13: web 单测（双空口径 + doc-file 工具）

**Files:**
- Modify: `apps/web/src/views/ledger-view-model.spec.ts`（双空口径用例）
- Create: `apps/web/src/views/doc-file.spec.ts`

- [x] **Step 13.1: ledgerStats 双空口径用例（ledger-view-model.spec.ts 追加）**

```ts
describe('ledgerStats 双空口径（customization-docs）', () => {
  it('doc_links 与平台上传件均为空才计入「无文档关联」', () => {
    const s = ledgerStats([
      mk(),                                                                    // 双空 → 计入
      mk({ docFiles: 1 }),                                                     // 仅上传件 → 不计入
      mk({ docLinks: [{ ref: 'https://a', note: null }] }),                     // 仅外链 → 不计入
      mk({ docFiles: 3, docLinks: [{ ref: 'doc/定制/x.doc', note: null }] }),   // 双有 → 不计入
    ]);
    expect(s.noDocs).toBe(1);
  });
});
```

- [x] **Step 13.2: doc-file.spec.ts（新建）**

```ts
import { describe, expect, it } from 'vitest';
import { DOC_ACCEPT, formatBytes } from './doc-file';

describe('formatBytes', () => {
  it('B/KB/MB/GB 阶梯 + 一位小数内舍入', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 MB');   // 后端上限值的人类可读形态
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe('3 GB');
  });
});

describe('DOC_ACCEPT', () => {
  it('由白名单后缀拼装（13 个、点前缀、含 pdf/rar/7z）', () => {
    expect(DOC_ACCEPT.split(',')).toHaveLength(13);
    expect(DOC_ACCEPT.startsWith('.doc,.docx')).toBe(true);
    expect(DOC_ACCEPT).toContain('.pdf');
    expect(DOC_ACCEPT).toContain('.7z');
    expect(DOC_ACCEPT).toContain('.rar');
  });
});
```

- [x] **Step 13.3: 全量 web 回归**

Run: `pnpm test:unit && pnpm build`
Expected: 全仓全绿（api/web 双侧）。

- [x] **Step 13.4: Commit**

```bash
git add apps/web/src/views/ledger-view-model.spec.ts apps/web/src/views/doc-file.spec.ts
git commit -m "test(web): 磁贴双空口径用例+doc-file 工具单测(accept 拼装/字节格式化)" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 5 组：部署配套与文档

### Task 14: compose 挂卷与环境变量白名单 + nginx 上传体积上限

**Files:**
- Modify: `ops/docker-compose.yml`（api 服务：environment 加 `KB_UPLOAD_ROOT`、volumes 加 uploads；进 `&appenv` 锚点但**卷只挂 api**）
- Modify: `ops/nginx.conf`（`location /api/` 加 `client_max_body_size 60m;`）

**Interfaces:**
- Consumes: Task 3 `resolveUploadRoot()` 的 env 读取（`KB_UPLOAD_ROOT`，未设时 dev 默认 tmpdir；容器内恒 `/data/uploads`）。

- [x] **Step 14.1: compose api 服务两处追加**

environment 块（`&appenv` 锚点内，`KB_SVN_AUTHOR_EMAIL_DOMAIN` 行后）追加——锚点会继承给 worker/mcp，各自不读本变量、无卷即无副作用，与 `KB_QA_TERM_DICT` 同款先例：

```yaml
      # —— customization-doc-upload：平台上传件根目录。读取方仅 api（上传/下载/清扫）；
      #  worker/mcp 经 *appenv 锚点继承到也无害（各自不读、也不挂 uploads 卷）
      KB_UPLOAD_ROOT: ${KB_UPLOAD_ROOT:-/data/uploads}
```

api 的 volumes 块（`../products:/data/products` 行后）追加——**仅 api 挂**（上传件是台账域数据，同步管道无感）：

```yaml
      - ../uploads:/data/uploads   # 平台上传件（staging + customizations/ 子树；服务器需预建，见 server-deploy-runbook）
```

（worker/mcp 的 volumes **不动**。）

- [x] **Step 14.2: nginx `/api/` 体积上限**

`location /api/` 块内（`proxy_read_timeout` 行后）追加：

```nginx
    # customization-doc-upload：上传件走本块（docs 路径不匹配 hooks/channels-test 的更长前缀/正则）。
    # 60m = 后端 50MB 语义上限 + multipart 边界余量；>60MiB 在此被 nginx 413（HTML 英文页），
    # 属任何代理硬顶的固有边界（deploy.md「两处上限联动」）。只放 /api/，不放大到 server 级。
    client_max_body_size 60m;
```

- [x] **Step 14.3: 验证（compose 插值与 conf 断言，不起栈）**

Run: `docker compose --env-file .env -f ops/docker-compose.yml config | grep -n "KB_UPLOAD_ROOT\|uploads"`
Expected: api 服务 environment 出现 `KB_UPLOAD_ROOT: /data/uploads`（或 .env 覆盖值）、api volumes 出现 `../uploads:/data/uploads`；worker/mcp 的 volumes **不含** uploads。

Run: `grep -n "client_max_body_size" ops/nginx.conf`
Expected: 恰 1 处，在 `location /api/` 块内。

- [x] **Step 14.4: Commit**

```bash
git add ops/docker-compose.yml ops/nginx.conf
git commit -m "feat(ops): api 挂 uploads 卷+KB_UPLOAD_ROOT 白名单(仅 api);nginx /api/ 放宽 client_max_body_size 60m" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 15: 三份文档（deploy / customization-ledger / server-deploy-runbook）

**Files:**
- Modify: `docs/kb-platform/deploy.md`（变量表 + 备份口径 + 预建目录 + 上限联动）
- Modify: `docs/kb-platform/customization-ledger.md`（三形态文档区与上传件行为）
- Modify: `docs/kb-platform/server-deploy-runbook.md`（0018 顺序）

- [x] **Step 15.1: deploy.md 三处**

1. 变量表（`KB_MCP_PORT` 行邻域）加一行：`KB_UPLOAD_ROOT` | `/data/uploads` | **api** | 平台上传件根目录（staging 与 customizations/ 子树）；**容器内恒 `/data/uploads`**（compose 写死挂载），仅 api 读写（worker/mcp 不挂卷）——customization-doc-upload 新增。
2. 备份小节（既有 `pg_dump` 行后）追加：**备份清单 = PG 卷 + uploads 目录**——`tar -C <仓库> -czf uploads-$(date +%F).tar.gz uploads/`；uploads 丢失时库行仍在（下载 410 显式暴露），PG 丢失时物理文件成为孤儿（可重建条目后手动归位或由清扫回收——按业务取舍决定恢复顺序，恢复演练先 PG 后 uploads）。
3. 新增小节「上传件目录与上限联动」：服务器**预建** `uploads/` 目录并定归属（compose 若自建会是 root 属主，容器内 node 进程写失败）；两处上限——后端语义上限单文件 50MB/每条目 20 个（中文 400），nginx `client_max_body_size 60m` 是代理硬顶，**>60MiB 请求被 nginx 以 HTML 413 拦截**（到不了后端，文案是 nginx 默认英文页）。

- [x] **Step 15.2: customization-ledger.md 上传件节**

追加「平台上传件」小节：详情卡「定制文档」三形态并存（仓库相对路径跳 /browse、http(s) 外链开新窗、平台上传件列表）；上传件行为——可管理（admin/项目管理员）时上传/删除入口，所有可访问用户可见可下载；限制（单文件 ≤50MB、13 后缀白名单、魔数抽查、每条目 20 个）；录入页 expand 与编辑弹窗同款（限自己条目）；磁贴「无文档关联」= doc_links 与上传件双空；下载 410 文案「文件已不在服务器上（可能已被清理），请联系管理员核对」= 行在盘缺（镜像规则：盘无行删、行无盘不动库，孤儿清扫兜底）。

- [x] **Step 15.3: server-deploy-runbook.md 部署顺序**

本轮迁移 `1760000000018-CustomizationDocs`（建表 customization_docs）与 uploads 卷同轮生效，顺序 = **服务器预建 `uploads/` 目录（定权限归属）→ load 新镜像 → 重启栈（挂载新卷）→ migrate（0018）**；新增环境变量仅 `KB_UPLOAD_ROOT`（默认 `/data/uploads` 通常无需在 .env 显式配置）；备份清单扩 uploads 目录（见 deploy.md）。

- [x] **Step 15.4: 验证与 Commit**

Run: `grep -n "KB_UPLOAD_ROOT" docs/kb-platform/deploy.md docs/kb-platform/server-deploy-runbook.md | head`
Expected: deploy.md 变量表行 + runbook 提及各至少 1 处。

```bash
git add docs/kb-platform/deploy.md docs/kb-platform/customization-ledger.md docs/kb-platform/server-deploy-runbook.md
git commit -m "docs: 上传件部署配套——变量表/备份扩 uploads/预建目录与上限联动/三形态文档区/0018 顺序" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 6 组：端到端验证

### Task 16: 全量验证（单测 + 构建 + dev 栈 curl 矩阵 + Playwright 走查 + 冒烟）

**Files:**
- 无新实现文件（只读验证 + 必要的测试数据清理；产出验证记录进 Verify 阶段报告）

**Interfaces:**
- Consumes: Task 1-15 全部交付物。

- [x] **Step 16.1: 单测与构建全量**

```bash
export PATH="$HOME/.nvm/versions/node/v24.18.0/bin:/usr/local/bin:$PATH"
pnpm test:unit && pnpm build
```
Expected: 全仓单测全绿（既有 1400+ + 新增 doc-storage / customizations-docs / web doc-file 等），build 三包通过。

- [x] **Step 16.2: dev 栈起来**

```bash
pnpm dev:pg && pnpm migrate
KB_API_PORT=3120 KB_UPLOAD_ROOT=/tmp/kb-uploads-e2e pnpm dev:api &
pnpm dev:web &   # 5173，代理 /api → 3120
```
（uploads 根指到独立 tmp 目录，避免污染默认根；验证后 `rm -rf /tmp/kb-uploads-e2e`。）

- [x] **Step 16.3: curl 矩阵（构造文件 → 两面 × 成功/4xx 全分支）**

构造测试文件（白名单魔数头）：

```bash
T=/tmp/kb-doc-e2e && mkdir -p $T
printf '\x50\x4b\x03\x04%0.sA' {1..200} > $T/ok.docx                      # PK 头合法 docx
printf 'hello 定制需求文本' > $T/ok.txt
printf '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1伪装' > $T/fake.docx              # OLE2 头冒充 docx → 魔数不符
printf 'MZ\x90\x00exe payload' > $T/bad.exe                                # 白名单外 → fileFilter
printf 'a\x00b' > $T/bin.txt                                               # 文本含 NUL → 魔数不符
truncate -s 52429k $T/big.docx && printf '\x50\x4b\x03\x04' | dd of=$T/big.docx bs=1 conv=notrunc   # 51MB 超限
```

登录 cookie（admin 与一名 customizer 各存一罐，照 smoke/既有 e2e 的登录端点）。断言矩阵（`curl -s -b admin.jar -F "file=@$T/ok.docx"` …）：

| # | 面 | 请求 | 期望 |
|---|---|---|---|
| 1 | ledger | POST ok.docx | 200，回 filename/sizeBytes/uploadedByName；审计 detail 白名单字段 |
| 2 | ledger | GET docs | 列表含 #1；`docFiles` 进 list 投影 |
| 3 | ledger | GET download | 200，`Content-Disposition: attachment; filename="download"; filename*=UTF-8''...`，字节数 = size |
| 4 | ledger | DELETE | 204；再 GET 列表空；磁盘文件消失 |
| 5 | ledger | POST fake.docx / bin.txt | 400「文件内容与扩展名不符」；`.staging` 零残留 |
| 6 | ledger | POST bad.exe | 400「不支持的文件类型，仅允许办公文档与常用归档格式」 |
| 7 | ledger | POST big.docx | 400「单个文件不能超过 50MB」（multer LIMIT_FILE_SIZE → 中文映射） |
| 8 | ledger | POST 跨项目 cid | 404 `{"message":"定制条目不存在"}` 同形 |
| 9 | ledger | POST 停用项目 | 409「项目已停用，无法维护定制台账；请先恢复」（先 PATCH disable，验完 restore） |
| 10 | entry | customizer POST ok.txt 到自己条目 | 200；审计带 `via:'entry'` |
| 11 | entry | customizer 对他人条目 POST/DELETE | 404 同形「定制条目不存在」；磁盘与库零写入 |
| 12 | entry | download 后 DELETE | 200 → 204；`users` 无关行 |
| 13 | sweep | `POST /admin/uploads/sweep`（admin） | 200 SweepReport；手工放一个库外文件进 customizations/ 子树 → deletedFiles +1 且库内文件不动 |

- [x] **Step 16.4: Playwright 走查（/tmp/kb-e2e 既有工程，chromium-1187）**

admin：台账页选条目 → 上传《定制需求文档.docx》（中文文件名）→ 列表出现（名/大小/上传人/时间）→ 下载（保存名 = 原中文名）→ 删除（confirm）→ 磁贴「无文档关联」计数回到含该条目；三形态并存断言：同条目带 doc_links 路径 + 外链 + 上传件时三类各自渲染。
customizer：录入页「我的条目」expand → 上传/下载/删除；编辑弹窗内 docs 区同款。
普通用户（有访问权非管理）：详情卡上传件可见可下载、无「上传文件」与「删除」按钮。
（每步 UI 反馈与数据一致；失败截图留 Verify 记录。）

- [x] **Step 16.5: >1MB 经反代路径**

优先：`docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build`（build 需 `--build-arg HTTP(S)_PROXY=http://192.168.50.32:7890`，见 network-proxy memory）起 8080，经 `http://127.0.0.1:8080/api/...` 上传 >1MB 文件成功 + 下载回读一致；并验证 60m 上限边界（>60MiB 得 nginx HTML 413）。
若本机 build 不可行：走 vite 5173 代理路径上传 >1MB 成功（证明 multipart 全链路非 dev 直连），并以 `grep client_max_body_size ops/nginx.conf` 断言 + Step 14.3 的 compose config 输出作为反代配置证据——**所走路径写进验证记录**。

- [x] **Step 16.6: 冒烟与清理**

```bash
API_URL=http://127.0.0.1:3120 pnpm smoke
rm -rf /tmp/kb-uploads-e2e /tmp/kb-doc-e2e   # dev 数据非生产语义
```
Expected: smoke 全绿。

- [x] **Step 16.7: 收尾 Commit（验证过程产物如 e2e 脚本调整）**

```bash
git add -A
git commit -m "chore: customization-doc-upload 端到端验证收尾(如有过程产物)" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```
（无过程产物则跳过本步，不造空提交。）

---

## 遗留与后续（记录自 Design Doc §12）

- **插库成功但 rename 失败窗口**（磁盘满/权限）：行在盘缺 → 下载 410 显式暴露 + 镜像规则（行无盘不动库）；发生率极低，不追加补偿机制。
- **nginx >60MiB 固有 413**（HTML 英文页）：任何代理硬顶的固有边界，deploy.md 写明，不追改。
- **dev 默认根在 os.tmpdir()/kb-uploads-dev**：清扫只扫 customizations/ 子树与 tmp 邻居隔离；dev 数据非生产语义。
- **multer 类型**：本地最小声明 `apps/api/src/types/multer.d.ts` 是主线；若团队后续装 `@types/multer` 则删除该文件（两处并存会冲突）。
- **worker/mcp 不挂 uploads 卷**：定稿——上传件是台账域数据，同步管道无感。
- **条目删除的物理文件 deferred 回收**：DB CASCADE 删行（既有 remove 不动），物理文件由孤儿清扫回收——是定稿语义，不为它改 remove。

## 自检结论（writing-plans Self-Review）

1. **Spec 覆盖**：delta spec 五条 Requirement → 任务映射齐——存储模型/上传限制（Task 1/2/3/4）、下载 410+RFC5987/删除生命周期（Task 5/7）、两面访问边界（Task 4 闸门 + Task 7/8 端点 + Task 9 矩阵）、台账三形态+双空磁贴+权限入口（Task 10/11/13）、录入页 expand/编辑弹窗（Task 12）、部署配套（Task 14/15）、E2E（Task 16）；tasks.md 16 项与 Task 1-16 一一对应（文首映射表）。
2. **占位符扫描**：无 TBD/TODO/「适当处理」类占位；每个代码步骤给出完整代码或精确锚点（文件:行/既有代码逐字复述）；所有中文报错文案在「全局约束」集中登记且任务内逐字引用。
3. **类型一致性**：跨任务名号核对过——`StagedUpload`（Task 4 定义 → Task 7 `toStaged` 返回）、`DOC_EXT_WHITELIST/DOC_MAX_FILE_BYTES/CustomizationDocView`（Task 2 → Task 7/9/10/13）、`resolveUploadRoot/verifyStaging/finalKey/commit/discard/contentDispositionValue`（Task 3 → 4/5/7/8）、`docUploadInterceptorOptions/toStaged/FileUploadExceptionFilter`（Task 7 → 8）、`DocFace`（Task 10 → 11/12）、`docsBase(face)` 两面路径与 Task 7/8 路由逐字一致；fake DataSource 的 `$N`（1 起）vs `params` 下标（0 起）偏移在 Task 4/5 的 SQL 注释里逐处标注。
