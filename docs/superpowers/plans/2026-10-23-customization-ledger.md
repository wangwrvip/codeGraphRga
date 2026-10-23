---
change: customization-ledger
design-doc: docs/superpowers/specs/2026-10-23-customization-ledger-design.md
base-ref: 77004afa92d7faeb26b78636cd2b58a9af9d4d82
archived-with: 2026-10-23-customization-ledger
---

# 定制台账（平台侧可写）实施计划（补挂记录）

> **For agentic workers:** 本计划是**补挂记录**：全部实现与验证已完成，tasks.md（`openspec/changes/customization-ledger/tasks.md`）五组任务全部勾选。步骤用 checkbox（`- [x]`）记录**已执行的实施顺序与验证结果**，不是待办清单；无需再调用 subagent-driven-development / executing-plans 执行本计划。若未来需要回溯实现意图，以设计文档为裁决依据，以本计划为实施顺序台账。

**Goal:** 在平台侧为每个项目提供可写的定制台账——手动维护定制条目（三元组唯一）+ CSV 批量导入 + 人工关联 SVN 提交修订号，点修订跳 diff。

**Architecture:** pnpm monorepo 三层落地：数据层（PG 迁移 + entity 元数据锚点，service 走原生 SQL）→ API 层（NestJS `admin/projects` 挂载 7 端点，类级 admin 兜底 + 方法级 admin/user + ProjectAccessGuard，审计 kind=`customization`）→ Web 层（Vue3 台账页 + 两个弹窗 + 纯函数 view-model/CSV 模块各自带单测）。CSV 解析全部在前端纯函数完成，服务端只做逐行归一与行级独立事务。

**Tech Stack:** NestJS（api）、TypeORM 迁移（原生 SQL up/down）、Vue3 + Element Plus 2.9（web）、Vitest（1396 单测）、Playwright chromium-1187（UI 走查）。

**Spec:** docs/superpowers/specs/2026-10-23-customization-ledger-design.md（背景与字段级裁决另见 open 阶段产物 proposal/specs/design）

## 补挂状态说明

- 基准提交 `77004af`（上一 change `fix-file-last-commit-outside-project-paths` 归档后的 `fix(web)` 提交）。本 change 全部改动位于该基准之后的工作树，**未随任务逐条提交**，由 change 收尾流程统一打包。
- 验证证据汇总对应 tasks.md 第 5 组：1396 单测、迁移双向、curl E2E 全链路、Playwright 12 断言、pnpm smoke——详见本文 Task 5。

## Global Constraints

- 产物语言 zh-CN；面向用户的错误/提示文案一律中文（如停用 409 文案「项目已停用，无法维护定制台账；请先恢复」）。
- `products/` 数据区只读原则不变：本 change 不触碰工作副本。
- 审计 `sync_events.kind` 受 16 字符上限约束（无 CHECK）：新 kind `'customization'`（13 字符）免迁移即可追加；`writeAudit` 位于 `packages/kb-core/src/audit.ts`。
- 迁移编号固定 `1760000000016`（紧接 `FileLastCommits1760000000015`）。
- 三元组唯一约束：`(project_id, custom_id, models, custom_date)`；`status` 取值 `in_progress|released|closed`（`@kb/shared` 单一事实源 `CUSTOMIZATION_STATUSES`，前端不手工镜像）。
- CSV 导入**绝不 UPDATE**：库内已存在整行跳过（含关联版本不追认）——这是被单测钉死的语义红线。
- 本机跑验证命令需前置 nvm node v24 PATH（系统 node v18 会 `node:sqlite` 崩；api dev 另需 `KB_API_PORT=3120`）。

---

### Task 1: 数据层（迁移 + entity + shared 常量 + 审计 kind）

**Files:**
- Create: `packages/db/src/migrations/1760000000016-CustomizationLedger.ts`
- Create: `packages/db/src/entities/customization.entity.ts`
- Create: `packages/db/src/entities/customization-revision.entity.ts`
- Create: `packages/shared/src/customizations.ts`
- Modify: `packages/db/src/data-source.ts`（migrations 数组尾部追加）
- Modify: `packages/db/src/entities/index.ts`（import 与导出两段：数组段 + `export {}` 段）
- Modify: `packages/shared/src/index.ts`（re-export `./customizations`）
- Modify: `packages/kb-core/src/audit.ts`（AuditKind 联合类型追加 `'customization'`，含注释说明 13 字符免迁移）

**Interfaces:**
- Consumes: 既有 `review-route.entity.ts` entity 风格（entity 仅作元数据锚点，service 走原生 SQL）；既有 `writeAudit`（kb-core）。
- Produces: 表 `customizations` / `customization_revisions`；entity `CustomizationEntity` / `CustomizationRevisionEntity`；`CUSTOMIZATION_STATUSES = ['in_progress','released','closed'] as const` 与类型 `CustomizationStatus`；AuditKind 含 `'customization'`。Task 2/3 直接依赖这些名字。

- [x] **Step 1.1: 写迁移（已执行）** <!-- comet-task:3daee942-377b-4d40-9f45-d34f460c858f -->

`CustomizationLedger1760000000016 implements MigrationInterface`，up/down 双向 SQL：

```sql
-- customizations（as-built：与 packages/db/src/migrations/1760000000016-CustomizationLedger.ts 逐字一致；
-- 初版记录曾写成 BIGSERIAL/customer_name 等不实列名，代码评审后按实际迁移修正）
CREATE TABLE customizations (
  id SERIAL PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  custom_id VARCHAR(64) NOT NULL CHECK (custom_id <> ''),
  models TEXT[] NOT NULL CHECK (cardinality(models) >= 1),  -- 评审修正：array_length 对空数组返回 NULL，CHECK 放行（死约束）
  custom_date DATE NOT NULL,
  summary VARCHAR(2000),
  category VARCHAR(64),
  customer VARCHAR(128),
  status VARCHAR(16) NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','released','closed')),
  release_confirm_by VARCHAR(64),
  release_publish_by VARCHAR(64),
  release_firmware VARCHAR(128),
  release_date DATE,
  doc_links JSONB NOT NULL DEFAULT '[]',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_customizations_entry UNIQUE (project_id, custom_id, models, custom_date)
);
CREATE INDEX ix_customizations_project_status ON customizations(project_id, status);
-- customization_revisions
CREATE TABLE customization_revisions (
  id SERIAL PRIMARY KEY,
  customization_id INTEGER NOT NULL REFERENCES customizations(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,  -- 冗余：join commits 不绕父表 + 反查
  revision INTEGER NOT NULL CHECK (revision > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_customization_revisions_custom_rev UNIQUE (customization_id, revision)
);
CREATE INDEX ix_customization_revisions_project_rev ON customization_revisions(project_id, revision);
```

关键裁决（照设计文档 §1）：三元组唯一索引以 `(project_id, custom_id)` 打头，兼做按定制号前缀查询；`doc_links JSONB` 是**实现补全**（open 阶段表单有文档关联但 DDL 漏列）；`customization_revisions` **不 FK commits**（同步管道派生缓存会重建）；`created_by` 不建列（审计 detail.actor 承载）；无软删除。

  ~~Step 1.2: 注册迁移 + down/up 双向验证~~（并入 Step 1.1 任务；证据见 Task 5 Step 5.2） <!-- comet-task:3daee942-377b-4d40-9f45-d34f460c858f -->

`data-source.ts` migrations 数组尾部追加 `CustomizationLedger1760000000016`。验证：`revert → migrate` 双向跑通（证据归 Task 5 Step 5.2 汇总），表结构与三项约束（三元组唯一 / models CHECK / status CHECK）核对无误。

- [x] **Step 1.3: entity 两枚（已执行）** <!-- comet-task:f1d0e836-3758-4033-a94f-dc4578f4df9b -->

`customization.entity.ts`：`@Entity('customizations') export class CustomizationEntity`；`customization-revision.entity.ts`：`@Entity('customization_revisions') export class CustomizationRevisionEntity`。两者登记进 `entities/index.ts` 的 entities 数组段与导出段（两处都加，漏一处运行期才炸）。

- [x] **Step 1.4: shared 常量 + 审计 kind（已执行）** <!-- comet-task:468051af-bbf7-447d-b8a3-8490b49f1231 -->

```ts
// packages/shared/src/customizations.ts
export const CUSTOMIZATION_STATUSES = ['in_progress', 'released', 'closed'] as const;
export type CustomizationStatus = (typeof CUSTOMIZATION_STATUSES)[number];
```

挂进 `packages/shared/src/index.ts` re-export；`packages/kb-core/src/audit.ts` AuditKind 追加 `| 'customization'`。

**Task 1 验证结果：** 迁移双向通过；类型编译进 `pnpm build` 全仓（Task 5 汇总）；单测覆盖归 Task 2/3 各自 spec。

---

### Task 2: API（apps/api/src/customizations/，7 端点 + 23 单测）

**Files:**
- Create: `apps/api/src/customizations/dto.ts`
- Create: `apps/api/src/customizations/customizations.service.ts`
- Create: `apps/api/src/customizations/customizations.controller.ts`
- Create: `apps/api/src/customizations/customizations.module.ts`
- Test: `apps/api/src/customizations/customizations.service.spec.ts`（23 用例）
- Modify: `apps/api/src/app.module.ts`（imports 数组追加 `CustomizationsModule`）

**Interfaces:**
- Consumes: Task 1 的表/类型/审计 kind；`ProjectAccessGuard`（名单外 404 同形）；`SessionUser`；`commits` 表（LEFT JOIN 补 author/date/message）。
- Produces: 7 条 REST 路由（Task 3 的 `api.ts` 按此对齐）；`ImportOutcome`（counts + failed 截 50 + warnings）。

- [x] **Step 2.1: DTO 形状闸（已执行）** <!-- comet-task:4f61d747-0f07-423c-b4ce-1ae111f295dd -->

`dto.ts` 四枚：`CreateCustomizationDto`（三元组必填）、`UpdateCustomizationDto extends CreateCustomizationDto`（全量提交）、`AddRevisionDto`、`ImportCustomizationsDto`（`rows: unknown[]` + `@ArrayMaxSize(500)`）。

- [x] **Step 2.2: service 归一收口 + 六个公开方法（已执行）** <!-- comet-task:03b30488-0b82-4883-8c36-e0ecf0878a19 -->

`customizations.service.ts` 方法签名（公开面）：

```ts
list(projectId: number): Promise<CustomizationView[]>
create(projectId: number, body: unknown, actor: SessionUser): Promise<CustomizationView>
update(projectId: number, cid: number, body: unknown, actor: SessionUser): Promise<CustomizationView>
remove(projectId: number, cid: number, actor: SessionUser): Promise<void>
importRows(projectId: number, rows: unknown[], actor: SessionUser): Promise<ImportOutcome>
addRevision(projectId: number, cid: number, revision: number, actor: SessionUser): Promise<CustomizationView>
removeRevision(projectId: number, cid: number, revision: number, actor: SessionUser): Promise<CustomizationView>
```

私有件：`assertWritable`（项目不存在 404 / 停用 409「项目已停用，无法维护定制台账；请先恢复」）、`requireEntry`（404）、`loadViews/loadViewById/groupViews/loadTripleKeys/insertEntry`。

归一规则（设计文档 §2，单一实现收口在 service）：
- `customId`：trim，空/纯空格 400，≤64 字符，**不做 FF 正则**（史前目录名合法）。
- `models`：逐项 trim、去空、去重、**排序**（PG 数组相等按元素与顺序，排序保证约束判定稳定），空数组 400，≤20 项。
- 日期：`YYYY-MM-DD` 与 `YYYY/M/D`（Excel 产物）都收，UTC 构造回验防 2024/2/30；DATE 出口一律 `to_char`（node-pg 把 DATE 解析成本地零点 Date，直接回传时区漂移）。
- 状态词：`进行中/已发布/已关闭` 与 enum 值都收，空默认 `in_progress`，未识别 400。
- 修订号：剥 `r/R` 前缀严格正整数。

行为红线：create 撞三元组 409（预检 + 23505 catch 双保险）；update 显式 `updated_at=now()`；import 绝不发 UPDATE（库内已存在整行跳过，含关联版本不追认）；行级独立事务，行失败不阻塞他行（行号+中文原因）；文件内重复三元组第一条为准（duplicate-in-file）；修订未同步 → 导入时条目照建 + warnings、单条接口则 400；并发同三元组由 unique 兜底报 skipped。

**实现期修正（已修复并被单测钉住）**：`importRows` 的 forEach→for 循环转换中，行内 `return` 曾误成整个方法 return（丢结果）——改 `continue`。

- [x] **Step 2.3: controller 路由与权限（已执行）** <!-- comet-task:a3d2fdc2-8b63-497f-8069-6be41bdc2355 -->

`@Controller('admin/projects')` 类级 `@Roles('admin')` 兜底；7 端点全部方法级 `@Roles('admin','user')` + `ProjectAccessGuard`（名单外 404 同形）；**import 路由声明先于 `:cid`**（否则被 `:cid` 吞掉）：

| 方法 | 路径 | 备注 |
|---|---|---|
| GET | `/:id/customizations` | LEFT JOIN commits 补 author/date/message |
| POST | `/:id/customizations` | 撞三元组 409 |
| POST | `/:id/customizations/import` | 声明在 `:cid` 之前 |
| PUT | `/:id/customizations/:cid` | 全量提交，可改三元组 |
| DELETE | `/:id/customizations/:cid` | 级联删修订，204 |
| POST | `/:id/customizations/:cid/revisions` | 未同步 400；重复 409；超 100 → 400 |
| DELETE | `/:id/customizations/:cid/revisions/:rev` | 不存在 404 |

审计 `kind='customization'`：create / update（changed 行级 diff）/ delete（revisions:n）/ import（counts+failed 截 50）/ revision-add / revision-remove；actor 三件套；detail 键走白名单。

- [x] **Step 2.4: module 注册（已执行）** <!-- comet-task:b8fa8073-76ac-49ff-88c8-71cd84b8632a -->

`customizations.module.ts` 声明后，`app.module.ts` imports 数组追加 `CustomizationsModule`。

- [x] **Step 2.5: service 单测 23 用例（已执行）** <!-- comet-task:6d7aa3bc-d994-419a-b046-c1a135092d13 -->

`customizations.service.spec.ts`（fake DataSource）：含「审计 detail 键=白名单」「409 零审计」「导入绝不发 UPDATE」「未同步 400 零写入」「UPDATE 含 `updated_at=now()`」「停用 409」等关键断言。

Run: `pnpm test:unit -- customizations`
Expected / 实际：23 用例全绿（1396 总量的一部分，Task 5 汇总）。

---

### Task 3: Web（api.ts + 纯函数模块 + 三组件 + 路由/入口）

**Files:**
- Modify: `apps/web/src/api.ts`（7 请求函数 + 视图类型，追加在文件尾部定制台账段）
- Create: `apps/web/src/views/ledger-view-model.ts`；Test: `apps/web/src/views/ledger-view-model.spec.ts`（5 用例）
- Create: `apps/web/src/views/ledger-csv.ts`；Test: `apps/web/src/views/ledger-csv.spec.ts`（12 用例）
- Create: `apps/web/src/components/CustomizationFormDialog.vue`
- Create: `apps/web/src/components/CustomizationImportDialog.vue`
- Create: `apps/web/src/views/CustomizationLedgerView.vue`
- Modify: `apps/web/src/routes.ts` + Test: `apps/web/src/routes.spec.ts`（新增路由与菜单归一断言）
- Modify: `apps/web/src/views/ProjectDetailView.vue`（右栏入口卡）

**Interfaces:**
- Consumes: Task 2 的 7 条 REST 路径与响应形状；`@kb/shared` 的 `CustomizationStatus`（**不手工镜像**）。
- Produces: `api.ts` 导出 `fetchCustomizations / createCustomization / updateCustomization / deleteCustomization / importCustomizations / addCustomizationRevision / removeCustomizationRevision` 与类型 `CustomizationView / CustomizationRevisionView / CustomizationDocLink / CustomizationPayload / CustomizationImportRow / CustomizationImportOutcome`；view-model 导出 `STATUS_LABELS / StatusFilter / LedgerStats / ledgerStats / filterLedger / diffUrl / firstLine / isHttpLink`；csv 导出 `CSV_HEADERS / TEMPLATE_CSV / LedgerCsvRow / decodeCsvText / parseCsv / splitMulti / gridToRows`。

- [x] **Step 3.1: api.ts 请求层（已执行）** <!-- comet-task:03af6a3f-39f9-4a3f-8d3b-37d1a5db4103 -->

7 个函数按 Task 2 路由表逐一对应（`/admin/projects/${projectId}/customizations...`）；DELETE 条目返回 `Promise<void>`，其余返回视图。视图类型 `status: CustomizationStatus` 直接 import 自 `@kb/shared`。

- [x] **Step 3.2: ledger-view-model.ts 纯函数 + 5 单测（已执行）** <!-- comet-task:f94f012c-cc90-43a2-bc5a-00501a40769c -->

`STATUS_LABELS`（enum→中文）、`ledgerStats`（4 磁贴统计 + 缺口小字）、`filterLedger`（搜索 + 状态 chips）、`diffUrl(productSlug, projectSlug, rev)`（跳 `/browse/...` diff，依赖 worker 已缓存的 commit_diffs，202 轮询属平台既有行为）、`firstLine(message)`、`isHttpLink(ref)`（文档关联 http 链接 vs mono 路径分叉）。

- [x] **Step 3.3: ledger-csv.ts 纯函数 + 12 单测（已执行）** <!-- comet-task:bad3c4f3-9ad3-49a0-a355-f46ca480c9b0 -->

```ts
export const CSV_HEADERS = ['定制号','型号','定制日期','类别','客户名','摘要','状态','研发确认人','测试发布人','固件版本','发布日期','关联版本'] as const;
export const TEMPLATE_CSV = `﻿${CSV_HEADERS.join(',')}\r\n`;  // BOM + 无示例行
```

`decodeCsvText(buffer)`：`TextDecoder('utf-8',{fatal:true})` 失败回退 GBK（`readAsText` 默认对坏字节静默替换不可用）；`parseCsv(text)`：RFC 4180 子集状态机（引号 / `""` / CRLF / 空行）；`gridToRows(grid)`：中文表头按名映射（列序不敏感），缺「定制号」列整体报错；`splitMulti(cell)`：多值单元格拆分（型号/关联版本）。

- [x] **Step 3.4: 三个 Vue 组件（已执行）** <!-- comet-task:d388e408-df78-424e-9ad8-422ec8c38020 -->

- `CustomizationFormDialog.vue`：三元组必填；型号 `multiple allow-create`；发布记录与文档关联可空后补。
- `CustomizationImportDialog.vue`：选文件→预览→确认→逐行结果四步；**el-dialog `#footer` 必须是直接子节点**（嵌 v-if 分支会崩编译器）。
- `CustomizationLedgerView.vue`：4 磁贴 + 缺口小字 / 搜索 + 状态 chips / el-table 7 列（操作列 `@click.stop`，highlight-current-row）/ sticky 详情卡三条线（文档:URL 外链或 mono 路径；代码关联:rN+作者·日期·首行，未同步灰标不可点；发布记录:kv 四行）/ 修订行内添加删除。
- **UI 走查发现并修复的真实 bug**：`onSaved` 必须原地 `Object.assign`——splice 替换行对象会让 el-table 清当前行 → `current-change(null)` → 详情面板丢选中。
- Element Plus 2.9 坑：el-select 新版 placeholder 是 span、input 初始 is-hidden（测试时先点 wrapper 再输入）。

- [x] **Step 3.5: 路由 + 入口卡 + 菜单归一断言（已执行）** <!-- comet-task:f1ae9878-caa3-49a6-b2b6-b892efa27344 -->

`routes.ts` 追加静态路由（静态段 `customizations` 使其不受 `/browse` 通配影响，scorer 静态段优先）：

```ts
{ path: '/projects/:id/customizations', component: () => import('./views/CustomizationLedgerView.vue') },
```

nav `['/projects','/']` **零改动**，菜单归一仍落「项目」——`routes.spec.ts` 补断言钉住。`ProjectDetailView.vue` 右栏加「定制台账」入口卡（不依赖 canManage）。权限口径：`canManage = isAdmin || 项目可加载`（平台无独立只读层，白名单即项目管理员，同评审人设置口径）。

**Task 3 验证结果：** view-model 5 + csv 12 = 17 用例全绿（routes.spec 新增断言并入既有 18 用例文件），并入 1396 总量；Playwright UI 走查覆盖页面主链路（Task 5 Step 5.4）。

---

### Task 4: 文档（docs/kb-platform/customization-ledger.md）

**Files:**
- Create: `docs/kb-platform/customization-ledger.md`

- [x] **Step 4.1: 运维/用户文档（已执行）** <!-- comet-task:6bf82eee-84bb-40c3-9933-d0e8624b4145 -->

内容六段：权限矩阵（admin / 名单内项目管理员 / 其他 404 同形）、字段字典（三元组 + 可空后补字段）、CSV 规范（12 列表头、编码 utf-8/GBK、模板下载、逐行结果语义、绝不 UPDATE 红线）、API 一览（Task 2 路由表）、审计白名单（kind=`customization` 与 detail 键）、FAQ。开篇注明取代 2026-10-14 定制关联方案中「平台只读渲染 index.json」的半边（该方案的仓库扫描管线未实施；将来落地可作批量预填源）。

**Task 4 验证结果：** 文档与实现一致性经 curl E2E 走查时对照核对（Task 5 Step 5.3）。

---

### Task 5: 验证（全部已执行，证据汇总）

**Files:** 无新增代码文件；证据产物为命令输出与 `/tmp/kb-e2e/shots/` 截图。

- [x] **Step 5.1: 全仓构建 + 单测（已执行）** <!-- comet-task:f4dbc11c-b5fd-4caa-9a34-3031c49f08cc -->

Run: `pnpm build`（全仓）；`pnpm test:unit`
Expected / 实际：build 通过；**1396 用例全绿**，其中新增 40（api 23 + web 17）。

- [x] **Step 5.2: 迁移双向验证（已执行）** <!-- comet-task:6ad596e8-9838-4606-821a-ceec8563bc34 -->

Run: 迁移 `revert → migrate` 往返。
Expected / 实际：双向通过；`customizations` / `customization_revisions` 表结构与三元组唯一、models/status CHECK、两枚索引逐一核对。

- [x] **Step 5.3: curl API E2E 全链路（已执行）** <!-- comet-task:ec56223b-1c44-49b1-af8a-76eaf30336ca -->

覆盖：创建归一（models 排序去重、日期 `YYYY/M/D` 容忍、状态中文词映射）/ 撞三元组 409 / 同号多行（不同型号或日期共存）/ 必填缺失中文 400 / 修订添加与未同步 400 / 混合导入逐行报告（成功+跳过+失败行号原因）/ update 行级 diff（6 字段）/ 审计落库（kind 与 detail 白名单键）/ 删除 204 后再取 404 / 列表 LEFT JOIN 元数据（author/date/message）。测试数据已清理。

- [x] **Step 5.4: Playwright UI 走查（已执行）** <!-- comet-task:73156307-225a-4f7b-b612-a04f77415bad -->

chromium headless（chromium-1187）。链路：登录 → 项目详情入口卡 → 新建条目 → 加修订（作者消息展示）→ 点修订跳 diff（r4161 缓存渲染）→ CSV 导入预览与逐行结果 → 刷新确认持久化 → UI 删除（确认框）。**12 断言全过**；截图留档 `/tmp/kb-e2e/shots/`。

- [x] **Step 5.5: 冒烟（已执行）** <!-- comet-task:2a30486b-80bd-43eb-a8dd-b0e320c34720 -->

Run: `pnpm smoke`
Expected / 实际：通过（api 健康、pg/redis、worker 队列）。

---

## 范围扩展（build 阶段用户追加，2026-10-23；详见 Design Doc §8）

- [x] **扩展 6.1: 范围扩展（已执行）** <!-- comet-task:c007ca89-4886-48ad-be49-a9300b178821 -->
- [x] **扩展 6.2: 范围扩展（已执行）** <!-- comet-task:5917551b-af43-414c-b3fa-a6cc8dbfaf78 -->
- [x] **扩展 6.3: 范围扩展（已执行）** <!-- comet-task:a5ac4144-f3f9-469c-b149-a6f89aa9ec1b -->
- [x] **扩展 6.4: 范围扩展（已执行）** <!-- comet-task:03b1cd84-9a60-4d11-9d3b-a894291a4df9 -->
- [x] **扩展 6.5: 范围扩展（已执行）** <!-- comet-task:0a13897e-47f8-4b17-9923-bd25a528bde5 -->
- [x] **扩展 6.6: 范围扩展（已执行）** <!-- comet-task:2bfb5923-76e2-4423-9445-3e1af2ea9fa7 -->

- [x] **Step 1.4b:（同组任务，见 tasks.md）** <!-- comet-task:1686f836-5ac0-43a2-b4d0-7991a5a6f7a2 -->
- [x] **Step 3.4b:（同组任务，见 tasks.md）** <!-- comet-task:fcfca575-1af3-492f-9d4a-eb5c5577439f -->
- [x] **Step 3.4c:（同组任务，见 tasks.md）** <!-- comet-task:245824ae-2c35-4db2-8c3c-9398ff6f560a -->
- [x] **Step 3.5b:（同组任务，见 tasks.md）** <!-- comet-task:31777542-12eb-4c5a-a740-95423a852bff -->

## 遗留与后续（记录自设计文档 §7，非本计划待办）

- 发布系统接入后：release 四字段降级旁证、按 customId 聚合多行条目。
- 扫描管线若将来落地：作批量预填源（导入 API 可直接复用）。
- commit_diffs 未缓存的修订点击跳 diff 依赖 worker 在跑（202 轮询），属平台既有行为。

## 自检结论

- **覆盖**：tasks.md 五组勾选项 ↔ Task 1–5 逐组对应，无缺项；设计文档 §1–§6 全部小节均有对应步骤。
- **一致性**：文中符号名（`CustomizationLedger1760000000016`、`CustomizationEntity`、`CUSTOMIZATION_STATUSES`、7 个请求函数、view-model/csv 导出、路由路径）均与工作树实际代码核对一致。
- **数字**：23 + 5 + 12 = 40 新增单测；1396 总量；12 Playwright 断言——与 tasks.md 第 5 组证据一致。
