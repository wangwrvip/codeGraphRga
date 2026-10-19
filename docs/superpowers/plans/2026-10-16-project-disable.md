---
change: project-disable
design-doc: docs/superpowers/specs/2026-10-16-project-disable-design.md
base-ref: fdcec3a171f395d2071f6c8e73b09eac9278d6e4
archived-with: 2026-10-19-project-disable
---

# project-disable 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给项目加一个可逆的「停用/恢复」开关：停用后真正停止自动活动（定时轮询、hook 唤醒、三个手动触发、评审超时提醒/升级），但数据仍可读（列表/详情/MCP/QA 只标注不拦截）。

**Architecture:** 停用位 = `projects.disabled_at TIMESTAMPTZ NULL`（additive nullable，取 PAT `revoked_at` 的「可空时间戳」形态）。正确性由**执行入口闸门**保证（`runProjectWatch` 轮次入口 + `sync.controller` 三个手动触发 + `TimeoutProcessor.run`），调度侧过滤（`reconcileAll` 跳过停用行）只负责省成本——两条入队路径（定时轮询、hook 唤醒）的唯一汇合点就是 `runProjectWatch`。生效不依赖 api→worker 新通道、不依赖重启：既有每 tick（默认 10s）的 `syncSchedules()` 全量对账自愈（见 design.md D2 与数据流图）。读侧单一事实源 = `ProjectViewDto.disabledAt` + MCP `ProjectMeta.disabledAt`；QA 只在既有 SSE `notice` 事件族加一条 `project-disabled` 提示。

**Tech Stack:** TypeORM（PostgreSQL 迁移/实体）、NestJS（api/worker）、Vue 3 + Element Plus（web）、Vitest（单测 + `KB_IT=1` 集成测试）、pnpm workspace。

**Spec:** `docs/superpowers/specs/2026-10-16-project-disable-design.md`（逐文件权威技术设计：D1–D9、边界条件 §5、测试策略 §6、迁移 §8）。任务边界见 `openspec/changes/project-disable/tasks.md`（19 任务 5 组，本计划 Task 1.1–5.4 逐一对应）。验收场景事实源是三个 delta spec：`openspec/changes/project-disable/specs/{kb-admin-management,commit-watch-notify,code-review-workflow}/spec.md`。高层决策见 `openspec/changes/project-disable/design.md`。

## Global Constraints

- **`products/` 数据区只读**（硬约束）：只允许 `svn update` / `svn cleanup` 等工作副本维护操作，禁止手工修改其中任何代码或数据。本 change 全部代码改动都在 `apps/`、`packages/`、`docs/`、`openspec/` 下。
- **审计 detail 绝不落明文密码或完整证书**：新 kind 的 detail 白名单固定为 `{action:'disable'|'restore', actor:{id,username,role}[, reason]}`（design §3.10）。
- **新审计 kind 必须 ≤16 字符**：取 `'project-admin'`（13 字符）。`sync_events.kind` 是 `VARCHAR(16) NOT NULL` 且无 CHECK ⇒ 新成员免迁移，但 `'project-lifecycle'`（17）会溢出，**不取**。
- **停用不碰 `projects.status` / `index_status` / `last_synced_rev`**：`status` 归同步管道独占写（`SvnSyncProcessor` 首行置 `syncing`、终态回写）；停用与它是正交维度；停用也不删索引、不删历史数据（design §1）。
- **不新增 `KB_*` 环境变量**：`ops/docker-compose.yml` 的显式白名单**不许改动**（design §8）。
- **迁移注册点是单个数组字面量**：`packages/db/src/data-source.ts` 第 17 行 `export const migrations = [...]`；新迁移要**两处**注册——顶部 `import` 一行 + 数组末位一项。新迁移类名 `ProjectDisable1760000000013`，文件名 `packages/db/src/migrations/1760000000013-ProjectDisable.ts`。
- **命令事实（直接用，不要自创）**：单测 `pnpm test:unit`；集成测试 `KB_IT=1 pnpm test:int`（脚本本体是 `KB_IT=1 vitest run int.spec --no-file-parallelism`）；全量构建 `pnpm build`（= `pnpm -r build`）；web 单构建 `pnpm --filter @kb/web build`（含 `vue-tsc --noEmit`）。跑单个测试文件用 `pnpm exec vitest run <相对路径>`（int 用例前置 `KB_IT=1`）。
- **`.vue` 组件不做渲染单测**（仓规）：组件可测逻辑出 SFC 到 `*-view-model.ts`，模板接线由同目录 `*-wiring.spec.ts` 的源码文本断言把守，类型由 `vue-tsc` 把守。
- **停用原因不落列**（design D8）：`disabledReason` 只进审计 detail，`projects` 表不加 reason 列。
- **共享契约改动必须两端同步**：`QaNoticeKind`（`packages/shared/src/qa-events.ts`）与 `ProjectViewDto` 是 api 与 web 共用的同一份类型；只改一端会让前端把原始 kind 落到兜底文案（design §7 风险表）。`ProjectMeta` 同理（MCP 面）。
- **D9 是收口、手动「加入评审」是显式不动**：`GET /projects/:id/commits` 的滞后回源**要**加停用判定（D9，第四条入队路径）；而 `POST /projects/:id/commits/:rev/review`（手动加入评审）**不闸**——它只建评审行，不跑同步管道、不触碰工作副本（design §5）。不要把闸门顺手加到这里。
- **两个「ProjectView」不要混**：`ProjectDetailView.vue` 的 `const p = ref<ProjectViewDto>()` 与 `ProjectListView.vue` 的 `projects = ref<ProjectViewDto[]>([])` 都来自 `@kb/shared` ⇒ `p.disabledAt` / `row.disabledAt` 由 Task 1.3 定型；`apps/web/src/api.ts:18` 的本地 `ProjectView` 是**另一处**（design §3.8 要求同步补字段，但它不是模板里 `disabledAt` 的类型来源）。
- **产物语言 zh-CN**（`.comet/config.yaml` 的 `classic.language: zh-CN`）。

## 文件面总览（File Structure）

| 文件 | 动作 | 职责 |
| --- | --- | --- |
| `packages/db/src/migrations/1760000000013-ProjectDisable.ts` | 新建 | 单条 additive DDL：加 `projects.disabled_at` |
| `packages/db/src/data-source.ts` | 改（import + 数组两处） | 注册迁移 |
| `packages/db/src/entities/project.entity.ts` | 改 | `disabledAt` 列映射 |
| `packages/shared/src/dto.ts` | 改 | `ProjectViewDto.disabledAt` |
| `apps/api/src/projects/projects.view.ts` | 改 | 白名单逐字段收口新字段 |
| `apps/api/src/projects/projects.service.ts` | 改 | `INFRA_FIELDS`、SET 幂等表达式、审计、`toViewRow` |
| `apps/api/src/projects/dto.ts` | 改 | `disabled` / `disabledReason` 字段与常量 |
| `apps/api/src/sync/sync.controller.ts` | 改 | 三个手动触发的前置 409 闸门 |
| `apps/api/src/history/history.service.ts` | 改 | D9：读时回源收口 |
| `packages/kb-core/src/audit.ts` | 改 | `AuditKind` 加 `'project-admin'` |
| `packages/kb-core/src/project.ts` | 改 | `ProjectRow.disabled_at?`（可选） |
| `packages/kb-core/src/projects-meta.ts` | 改 | `ProjectMeta.disabledAt` + 两个 SQL 分支 |
| `packages/shared/src/qa-events.ts` | 改 | `QaNoticeKind` 加 `'project-disabled'` + `disabledAt?` |
| `apps/api/src/qa/qa.service.ts` | 改 | 发 `notice{kind:'project-disabled'}` |
| `apps/web/src/views/qa-view-model.ts` | 改 | `applyNotice` 文案映射 |
| `apps/worker/src/watch/watch-scheduler.service.ts` | 改 | 对账跳过停用行 |
| `apps/worker/src/watch/watch.processor.ts` | 改 | 轮次入口停用闸门 |
| `apps/worker/src/review/timeout.processor.ts` | 改 | 超时提醒/升级静默 |
| `apps/web/src/api.ts` | 改 | `ProjectView.disabledAt` + `setProjectDisabled` |
| `apps/web/src/views/ProjectDetailView.vue` | 改 | 停用横幅 + 维护状态段 + 按钮禁用 |
| `apps/web/src/views/ProjectListView.vue` | 改 | 维护状态列 + 折叠切换 + 同步按钮条件 |
| `apps/web/src/views/__tests__/project-list-wiring.spec.ts` | 新建 | 列表折叠/标注与详情页停用段接线断言 |
| `docs/kb-platform/*.md`、`CLAUDE.md`、`AGENTS.md` | 改 | 文档落点 |

## 必做：Design §4「Build 阶段需同步更新的测试夹具」（跨任务，独立步骤）

新增**必填**字段会打断既有夹具，属预期工作量（design §4）。以下步骤独立执行、可在编译/测试报错时回头补：每个字段落地的同一提交里就要补齐对应夹具，否则 `pnpm build` 或 `pnpm test:unit` 会先红。

- [x] **Step F1 盘点 ProjectViewDto 夹具**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && grep -rn "ProjectViewDto\|toProjectView(" apps packages --include=*.ts | grep -v dist | grep -v "packages/shared/src/dto.ts"
```

Expected: 命中 `apps/api/src/projects/projects.view.ts`、`apps/api/src/projects/projects.service.ts`（产品代码，Task 1.3 会改）与 api 测试里的视图对象构造点。凡显式构造 `ProjectViewDto` 字面量的地方补 `disabledAt: null`。

- [x] **Step F2 盘点 ProjectMeta 夹具（MCP 面）**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && grep -rn "ProjectMeta\|listProjectMetas\|kb_projects" apps/mcp packages/kb-core --include=*.ts | grep -v dist
```

Expected: 命中 `packages/kb-core/src/projects-meta.ts`、`apps/mcp/src/tools/{types.ts,kb-projects.ts}`、`packages/kb-core/src/project-access.spec.ts`。后者若构造 `ProjectMeta` 字面量，补 `disabledAt: null`。

- [x] **Step F3 盘点 TimeoutRow 夹具（worker 评审）**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && grep -rn "project_name" apps/worker/src/review --include=*.spec.ts
```

Expected: 命中 `apps/worker/src/review/timeout.processor.spec.ts` 的 `const ROW = { id: 21, ... }`。给该字面量补 `disabled_at: null`（Task 3.3 把 `disabled_at` 声明为**必填**）。

- [x] **Step F4 盘点 web `ProjectView` 夹具 + 既有接线断言（两处，第二处是本计划新发现）**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && grep -rn "ProjectView\b" apps/web/src --include=*.ts --include=*.vue | grep -v "ProjectViewDto"
```

Expected:
1. `apps/web/src/api.ts:18` 的 `ProjectView` 接口本身（Task 4.2 改）；
2. **`apps/web/src/views/project-entry-wiring.spec.ts` 里有两条断言会被本 change 弄红，Task 4.3 逐条对账**（已读该文件核对到具体行）：

   a. `describe('项目列表详情入口（全员）')` 钉的是同步按钮**逐字整 tag**：

```ts
expect(listSrc).toMatch(/<el-button size="small" @click="trigger\(row, 'sync'\)">同步<\/el-button>/);
```

   Task 4.1 把它变成「`v-if="!row.disabledAt"` 的按钮 + `v-else` 的置灰按钮」⇒ 该正则不再匹配。放宽成两段：`listSrc` 含 `trigger(row, 'sync')` 且含 `v-if="!row.disabledAt"`。**同一个 `it` 里的 `.not.toMatch(/<template v-if="isAdmin">/)` 必须保留**（它防的是「整组 isAdmin 包裹」的回退）。

   b. `describe('管理面委托接线（project-admin-delegation）')` 钉的是「详情页**没有** isAdmin」：

```ts
expect(detailSrc).not.toMatch(/v-if="isAdmin"/);
```

   Task 4.2 的「维护状态」段按 design §3.11 **就是** `v-if="isAdmin"` 门控（项目管理员停用会被后端 `INFRA_FIELDS` 403，UI 提前隐藏避免「看着能点却必失败」）⇒ 这条必然变红，改成「**恰好一处**且就是该段」（见 Task 4.3 Step 6）。

   同一 describe 里 `<[a-z-]+ v-if="canManage"` 的计数断言**仍是 5**（本 change 不动 canManage 门控），`listSrc` 的**导入**按钮断言仍成立（导入保持 `v-if="isAdmin"`）⇒ 这两条**不要**动。

- [x] **Step F5 全仓夹具冒烟**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build && pnpm test:unit
```

Expected: 全绿。`ProjectRow.disabled_at` 是**可选**字段 ⇒ kb-core 既有夹具零改动（design §4）。

---

## 第 1 组：数据层（迁移与实体）

### Task 1.1 新增迁移 `1760000000013-ProjectDisable` 并注册

**Files:**
- Create: `packages/db/src/migrations/1760000000013-ProjectDisable.ts`
- Modify: `packages/db/src/data-source.ts`（顶部 import 一行 + 第 17 行数组末位一项）

**Interfaces:**
- Consumes: 无
- Produces: 迁移类 `ProjectDisable1760000000013`（`up` 加列 / `down` 删列）；DB 列 `projects.disabled_at TIMESTAMPTZ NULL`，后续所有任务读的就是它

- [x] **Step 1: 写迁移文件**（体例照 `packages/db/src/migrations/1760000000012-AiReviewBatch.ts`）

```ts
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** project-disable：projects 追加 disabled_at timestamptz（停用时刻；NULL = 启用中）。
 *  additive nullable：存量行全 NULL ⇒ 语义天然是「全部启用中」，升级零行为变化；
 *  不加索引（disabled_at 只做非空判定，projects 行数小）；无回填。
 *  down 为纯逆操作：DROP COLUMN IF EXISTS。
 *  ⚠ 部署侧 load 新镜像后必须重跑 migrate（design §8），否则 PATCH 停用报「列不存在」。 */
export class ProjectDisable1760000000013 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects ADD COLUMN disabled_at TIMESTAMPTZ`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects DROP COLUMN IF EXISTS disabled_at`);
  }
}
```

- [x] **Step 2: 注册（两处，缺一不可）**

`packages/db/src/data-source.ts` 顶部 import 段末位加：

```ts
import { ProjectDisable1760000000013 } from './migrations/1760000000013-ProjectDisable';
```

第 17 行的**单个**数组字面量（原样，供对照——它是唯一注册点）：

```ts
export const migrations = [InitFoundation1760000000000, ProjectsSlugComposite1760000000001, CommitNotifyReview1760000000002, AiQaMcp1760000000003, SvnMtlsCred1760000000004, ReviewFiles1760000000005, CommitDiffs1760000000006, CommitDiffPath1760000000007, UserAdmin1760000000008, ProjectUserAccess1760000000009, ReviewerConsensus1760000000010, AiReviewBatch1760000000012];
```

改后（**只**在末位追加一项；顺序即执行顺序，新迁移恒在末尾）：

```ts
export const migrations = [InitFoundation1760000000000, ProjectsSlugComposite1760000000001, CommitNotifyReview1760000000002, AiQaMcp1760000000003, SvnMtlsCred1760000000004, ReviewFiles1760000000005, CommitDiffs1760000000006, CommitDiffPath1760000000007, UserAdmin1760000000008, ProjectUserAccess1760000000009, ReviewerConsensus1760000000010, AiReviewBatch1760000000012, ProjectDisable1760000000013];
```

- [x] **Step 3: 跑迁移验证（本地 dev 库）**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build && pnpm migrate
```

Expected: 输出含 `Migration ProjectDisable1760000000013 has been executed successfully.`。再查库确认：

```bash
docker compose --env-file .env -f ops/docker-compose.yml exec -T postgres psql -U kb -d kb -c "select count(*) from migrations" -c "\d projects"
```

Expected: `migrations` 计数比升级前 +1；`projects` 列表里出现 `disabled_at | timestamp with time zone |`。

- [x] **Step 4: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add packages/db/src/migrations/1760000000013-ProjectDisable.ts packages/db/src/data-source.ts && git commit -m "feat(db): projects 加 disabled_at 迁移（1760000000013）"
```

### Task 1.2 `ProjectEntity` 补 `disabledAt` 列映射

**Files:**
- Modify: `packages/db/src/entities/project.entity.ts`（项目级配置段，`watch_interval_sec` 附近）

**Interfaces:**
- Consumes: Task 1.1 的 `disabled_at` 列
- Produces: `ProjectEntity.disabledAt!: Date | null` —— 被 `projects.service.ts`（`toViewRow` 的 `as ProjectEntity`）、`watch.processor.ts`（`repo.findOne` 的 `select`）、`watch-scheduler.service.ts`（`where: { disabledAt: IsNull() }`）、`projects.view.ts`（`toProjectView(p: ProjectEntity)`）消费

- [x] **Step 1: 加列映射**

```ts
  // —— project-disable：停用时刻（NULL = 启用中）。与 status 正交：status 归同步管道独占写，
  //     本列只表达「不再维护」。用时间戳而非布尔列 —— 同时给出「是否停用」（非空判定）与「何时停用」。
  @Column({ name: 'disabled_at', type: 'timestamptz', nullable: true }) disabledAt!: Date | null;
```

- [x] **Step 2: 类型与构建验证**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build
```

Expected: 全绿（此刻尚无消费方，纯加字段）。

- [x] **Step 3: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add packages/db/src/entities/project.entity.ts && git commit -m "feat(db): ProjectEntity 映射 disabled_at"
```

### Task 1.3 `ProjectViewDto.disabledAt` 与 api 视图收口

**Files:**
- Modify: `packages/shared/src/dto.ts`（`ProjectViewDto`，第 33 行 `hookTokenMasked` 之后）
- Modify: `apps/api/src/projects/projects.view.ts`（`toProjectView`）
- Modify: `apps/api/src/projects/projects.service.ts`（`toViewRow`，第 314 行起）

**Interfaces:**
- Consumes: Task 1.2 的 `ProjectEntity.disabledAt`
- Produces: 线上 JSON 形态 `disabledAt: string | null`（ISO 或 null）；被 web `ProjectView`（Task 4.2）、列表/详情页（Task 4.1/4.2）消费

- [x] **Step 1: shared DTO 加字段**

```ts
  hookTokenMasked: string | null;
  /** project-disable：停用时刻（ISO 或 null）。非 null 即「已停用」，读侧只标注不拦截。 */
  disabledAt: string | null;
```

- [x] **Step 2: `toViewRow` 补行字段**（`apps/api/src/projects/projects.service.ts`，`toViewRow` 内 `watchIntervalSec: r.watch_interval_sec ?? null,` 那一行之后）

```ts
      watchIntervalSec: r.watch_interval_sec ?? null,
      disabledAt: (r.disabled_at ?? null) as Date | null,   // snake→camel 手工映射：漏了这行 p.disabledAt 恒为 undefined
```

（`list()`/`get()` 走 `SELECT p.*` ⇒ 新列自动在行里，**不改 SQL**。）

- [x] **Step 3: `toProjectView` 白名单逐字段补**（`apps/api/src/projects/projects.view.ts`，`hookTokenMasked` 行后）

```ts
    hookTokenMasked: p.hookTokenMasked ?? null,
    // project-disable：唯一「停用与否」的读侧事实源；凭据仍不出 API（本函数即收口）
    disabledAt: p.disabledAt ? new Date(p.disabledAt).toISOString() : null,
```

- [x] **Step 4: 夹具与构建验证**

按 Step F1 盘点结果补齐 api 侧显式构造 `ProjectViewDto` 的测试字面量（补 `disabledAt: null`）。然后：

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build && pnpm test:unit
```

Expected: 全绿。若有夹具缺字段，`vue-tsc`/`tsc` 会**指名报错**（这正是必填字段的价值）。

- [x] **Step 5: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add packages/shared/src/dto.ts apps/api/src/projects/projects.view.ts apps/api/src/projects/projects.service.ts && git commit -m "feat(api): ProjectViewDto 加 disabledAt 并逐字段收口"
```

### Task 1.4 kb-core：审计 kind、`ProjectRow`、`ProjectMeta`（含 MCP 面）

**Files:**
- Modify: `packages/kb-core/src/audit.ts`（`AuditKind` 联合，第 7–26 行）
- Modify: `packages/kb-core/src/project.ts`（`ProjectRow`，第 6–11 行）
- Modify: `packages/kb-core/src/projects-meta.ts`（`ProjectMeta` + `listProjectMetas` 的**两个** SQL 分支，第 26–51 行）

**Interfaces:**
- Consumes: Task 1.1 的列（`SELECT p.*` 已含）
- Produces:
  - `AuditKind` 新成员 `'project-admin'` —— 被 `projects.service.ts`（Task 2.2）消费

```ts
export type AuditKind = /* …既有成员一字不动… */ | 'review-routes' | 'project-admin';
```

  - `ProjectRow.disabled_at?: Date | null`（**可选** ⇒ kb-core 既有夹具零改动）—— 被 `history.service.ts`（Task 2.4）、`qa.service.ts`（Task 4.2 之外的 api 面）消费
  - `ProjectMeta.disabledAt: string | null` —— 被 MCP `kb_projects` 响应消费

- [x] **Step 1: `AuditKind` 加成员并写明 detail 白名单与长度上限**

```ts
  // 'project-admin'：项目生命周期写操作（disable/restore）。detail 白名单
  // {action:'disable'|'restore', actor:{id,username,role}[, reason]}——绝不含凭据材料。
  // 与平台级 'user-admin'（projectId=null）对称：本 kind 带项目归属，时间线按项目聚合。
  // ⚠ sync_events.kind 是 VARCHAR(16) 且无 CHECK：新成员免迁移，但长度必须 ≤16（本值 13），勿加长。
  | 'project-admin';
```

- [x] **Step 2: `ProjectRow` 加可选字段**

```ts
export interface ProjectRow {
  id: number; slug: string; name: string; svn_url: string; product_slug: string;
  status: string; index_status: string;
  cred_enc: string | null; cred_iv: string | null; cred_tag: string | null;
  has_cert: boolean; cert_enc: string | null; cert_iv: string | null; cert_tag: string | null;
  /** project-disable：停用时刻（可空）。声明为可选 —— SELECT p.* 已含该列，
   *  读侧（history 滞后回源 / QA notice）据此停掉自动行为；可选性保证既有夹具零改动。 */
  disabled_at?: Date | null;
}
```

- [x] **Step 3: `ProjectMeta` 加字段 + 两个 SQL 分支补投影**

```ts
export interface ProjectMeta {
  /* …既有字段… */
  lastSyncedRev: number | null;
  /** project-disable：停用时刻（ISO 或 null）；MCP 项目清单据此标注「已停用」 */
  disabledAt: string | null;
}
```

两个分支（user 白名单 JOIN 分支与 admin 全量分支）的 `SELECT` 都补 `p.disabled_at`（`p.last_synced_rev` 之后），map 里补：

```ts
    lastSyncedRev: r.last_synced_rev === null ? null : Number(r.last_synced_rev),
    disabledAt: r.disabled_at == null ? null : new Date(r.disabled_at as string).toISOString(),
```

- [x] **Step 3.5: MCP 侧把 `disabledAt` 透出到 `kb_projects` 输出**（`apps/mcp/src/tools/kb-projects.ts`）

已读核对：`ProjectMeta` **只**定义在 `packages/kb-core/src/projects-meta.ts`，MCP 侧没有镜像类型 ⇒ 只需在工具输出映射里透出。该文件 `:11` 取 `listProjectMetas(deps.ds, toViewer(ctx))`，`:16` 有 `lastSyncedRev: m.lastSyncedRev,`。紧跟该行补：

```ts
    disabledAt: m.disabledAt,
```

并给同文件 `:20` 的清单文案模板追加停用标注（让 agent 一眼区分「已归档」与「空项目」）：

```ts
    ...projects.map((p) => `- ${p.project}（${p.name}，索引 ${p.indexStatus}，最近同步 ${p.lastSyncedRev === null ? '无记录' : `r${p.lastSyncedRev}`}${p.disabledAt ? '，**已停用**' : ''}）`),
```

`kb_projects` **不写审计**（`sync_events.project_id NOT NULL` 所限）⇒ 本步只改输出形状，无写入面。

- [x] **Step 4: 按 Step F2 补 MCP/kb-core 夹具，并验证**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build && pnpm test:unit
```

Expected: 全绿。

- [x] **Step 5: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add packages/kb-core/src/audit.ts packages/kb-core/src/project.ts packages/kb-core/src/projects-meta.ts && git commit -m "feat(kb-core): project-admin 审计 kind、ProjectRow.disabled_at、ProjectMeta.disabledAt"
```

---

## 第 2 组：api（PATCH 停用/恢复与触发闸门）

### Task 2.1 `UpdateProjectDto` 加停用/恢复与停用原因字段

**Files:**
- Modify: `apps/api/src/projects/dto.ts`（常量段在 `UpdateProjectDto` **之前**；字段加在类内 `hookToken` 之后）

**Interfaces:**
- Consumes: 无
- Produces: `UpdateProjectDto.disabled?: boolean`、`UpdateProjectDto.disabledReason?: string` —— 被 `projects.service.ts`（Task 2.2）与 `sync.controller` 之外的 PATCH 入口消费；常量 `DISABLED_REASON_MAX = 200`

- [x] **Step 1: 加常量**（与 `present`/`clampWatchIntervalSec` 同段，必须在类定义**之前**——装饰器表达式在类定义时求值）

```ts
/** 停用原因的长度上限（只进审计 detail，不落列；design D8） */
export const DISABLED_REASON_MAX = 200;
```

- [x] **Step 2: 加字段**

```ts
  /**
   * 停用（true）/ 恢复（false）。停用记服务端时刻且**幂等**（重复停用不刷新，由 SQL 的 COALESCE 给出）；
   * 恢复置 NULL。属基础设施字段分级（INFRA_FIELDS）⇒ 仅 admin；非 admin 提交 → 403 整体拒绝。
   * 用 `present` 而非 `@IsOptional()`：后者把 null 一并跳过，而本字段无 null 语义（布尔开关）。
   */
  @ValidateIf(present) @IsBoolean() disabled?: boolean;

  /**
   * 停用原因，可选，≤200 字符；**只写审计 detail、不落列**。仅在 disabled=true 时有意义，恢复时忽略。
   * 无 enabled/disabled 开关语义 ⇒ 必须 `@IsOptional()`（省略合法）。
   */
  @IsOptional() @IsString() @MaxLength(DISABLED_REASON_MAX) disabledReason?: string;
```

- [x] **Step 3: 校验层验证**（`@MaxLength`/`@IsBoolean` 的 400 必须来自校验层：`message` 是数组且点名该字段）

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build
```

Expected: 全绿（`MaxLength`、`IsBoolean`、`ValidateIf` 已在文件既有 import 中）。

- [x] **Step 4: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/api/src/projects/dto.ts && git commit -m "feat(api): UpdateProjectDto 加 disabled/disabledReason"
```

### Task 2.2 `ProjectsService`：字段分级、幂等 SET、审计、`toViewRow`

**Files:**
- Modify: `apps/api/src/projects/projects.service.ts`（`INFRA_FIELDS` 第 44 行；`update()` 第 224–311 行；`toViewRow` 第 314 行——后者已在 Task 1.3 完成）

**Interfaces:**
- Consumes: Task 2.1 的 DTO 字段；Task 1.3 的 `toViewRow.disabledAt`；Task 1.4 的 `AuditKind='project-admin'`
- Produces: 审计行 `kind='project-admin'`、`status='ok'`、`detail={action,actor[,reason]}`；DB 列 `disabled_at` 的写入口（`COALESCE(disabled_at, now())` / NULL）

- [x] **Step 1: `INFRA_FIELDS` 追加两字段**（第 44 行，常量注释里的「向前兼容规则」已覆盖本追加）

```ts
export const INFRA_FIELDS = ['name', 'svnUrl', 'credentials', 'hookToken', 'disabled', 'disabledReason'] as const;
```

既有前置闸（第 228 行 `if (actor.role !== 'admin' && INFRA_FIELDS.some(...))`）即自动生效：非 admin 提交任一者 → `403 需要管理员权限`，**先于任何 SET 构造与查库** ⇒ 零部分落库。

- [x] **Step 2: SET 段加幂等表达式**（放在「项目级配置」段内、`llmSummaryEnabled` 之后）

```ts
    // project-disable：停用用**裸表达式**（幂等的来源在 SQL 里，不依赖应用层判断）——
    // 重复停用不刷新时刻（COALESCE），恢复直接置 NULL。注意停用分支不 push 参数，
    // 因此下方的 `params.push(id)` 与 `$${params.length}` 序号仍自洽。
    if (dto.disabled !== undefined) {
      if (dto.disabled) sets.push('disabled_at = COALESCE(disabled_at, now())');
      else push(null, 'disabled_at');
    }
```

- [x] **Step 3: 审计**（业务写成功之后、非事务；与既有 `cred/p12-convert` 同位，即 `if (cred?.converted) await writeAudit(...)` 之后）

```ts
    if (dto.disabled !== undefined) {
      // detail 白名单：{action, actor[, reason]}——绝不含凭据材料（Global Constraints）
      await writeAudit(this.ds, id, 'project-admin', 'ok', {
        action: dto.disabled ? 'disable' : 'restore',
        actor: { id: actor.id, username: actor.username, role: actor.role },
        ...(dto.disabled && dto.disabledReason ? { reason: dto.disabledReason } : {}),
      });
    }
```

- [x] **Step 4: 编译**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build
```

Expected: 全绿（`actor: SessionUser` 已有 `id/username/role`；`'project-admin'` 已在 Task 1.4 入联合）。

- [x] **Step 5: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/api/src/projects/projects.service.ts && git commit -m "feat(api): PATCH 停用/恢复（admin-only、幂等、写 project-admin 审计）"
```

### Task 2.3 `sync.controller`：三个手动触发的前置 409 闸门

**Files:**
- Modify: `apps/api/src/sync/sync.controller.ts`（`@nestjs/common` import 加 `HttpException`；`import`/`sync`/`reindex` 三处 `enqueueSync` **之前**调用；新增私有方法 `assertEnabled`）

**Interfaces:**
- Consumes: DB 列 `disabled_at`
- Produces: `409`（`HttpStatus.CONFLICT`）响应体 `项目已停用，无法触发同步；请先恢复`；`GET :id/events` **不受影响**

- [x] **Step 1: 加私有闸门方法**（放类内末位）

```ts
  /**
   * project-disable：停用项目拒绝一切**人主动触发**的同步（导入/同步/重建索引）。
   *
   * 为什么在 controller 而不是 enqueueSync：`history.service.ts` 的**滞后回源**（读路径）也调
   * `enqueueSync`，闸门放进去会让 `GET /projects/:id/commits` 在停用时炸成 409。
   * 为什么 409 而不是 403：既有冲突族先例（「项目索引未就绪」「项目 slug 已存在」皆 CONFLICT），
   * 且 admin 自己触发也会被拒 ⇒ 真相是冲突状态，不是「换个人就能做」。
   * ⚠ 将来新增「人主动触发同步」的写接口，必须同样加闸（测试钉住现有三处）。
   */
  private async assertEnabled(id: number): Promise<void> {
    const row = (await this.ds.query('SELECT disabled_at FROM projects WHERE id=$1', [id]))[0];
    if (row?.disabled_at) {
      throw new HttpException('项目已停用，无法触发同步；请先恢复', HttpStatus.CONFLICT);
    }
  }
```

- [x] **Step 2: 三处入口调用**（先闸门、后入队；项目不存在保持既有行为，不引入行为漂移）

```ts
  async import(@Param('id', ParseIntPipe) id: number) {
    await this.assertEnabled(id);
    return { jobId: await this.queue.enqueueSync(id, 'auto') };
  }
  // sync / reindex 同形：await this.assertEnabled(id); 然后原有 enqueueSync 一字不动
```

- [x] **Step 3: 编译**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build
```

- [x] **Step 4: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/api/src/sync/sync.controller.ts && git commit -m "feat(api): 停用项目三个手动触发返回 409"
```

### Task 2.4 api：D9 读时回源收口 + api 集成测试

**Files:**
- Modify: `apps/api/src/history/history.service.ts`（`commits()` 第 69 行）
- Test: `apps/api/test/projects-config.int.spec.ts`（扩展，design §6 行 1）
- Test: `apps/api/test/sync-trigger.int.spec.ts`（扩展，design §6 行 2 与行 3）
- Test: `apps/api/test/history-commits.int.spec.ts`（**新增用例**——见下方 Step 5 的理由）

**Interfaces:**
- Consumes: Task 1.4 的 `ProjectRow.disabled_at?`；`getProjectRow` 的 `SELECT p.*`（`row` 已是它的产物 ⇒ **零额外查询**）
- Produces: 停用项目的 `GET /projects/:id/commits` 恒 `syncing=false` 且**零入队**

- [x] **Step 1: D9 守卫**（`apps/api/src/history/history.service.ts` 第 69 行）

```ts
    // project-disable（D9）：停用项目不做滞后回源——这是第四条入队路径（读路径）。
    // row 来自 getProjectRow（SELECT p.*），disabled_at 已在行里，零额外查询。
    if (!row.disabled_at && head !== null && (maxRev === null || maxRev < head)) {
      syncing = true;
      void this.queue.enqueueSync(projectId, 'auto').catch(() => undefined);
    }
```

停用项目的历史页只回缓存 + `asOf`，`syncing` 恒 `false`（响应形状逐字不变）。

- [x] **Step 2: 写 `projects-config.int.spec.ts` 的停用/恢复用例**（沿用文件既有 `patch()`/`row()`/`expectRejected()` 工具；`userCookie` 已是名单内的项目管理员）

```ts
  it('admin 停用 → disabled_at 落库、disabledAt 回显、审计行 project-admin/disable 带 actor，无 reason 键', async () => {
    const t0 = new Date().toISOString();
    const r = await patch({ disabled: true });
    expect(r.status).toBe(200);
    expect(typeof r.body.disabledAt).toBe('string');
    const db = await row();
    expect(db.disabled_at).not.toBeNull();
    expect(new Date(db.disabled_at as string).toISOString() >= t0).toBe(true);
    const ev = (await ds.query(
      `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 AND kind='project-admin' ORDER BY id DESC LIMIT 1`, [pid],
    )) as Array<{ kind: string; status: string; detail: Record<string, unknown> }>;
    expect(ev[0].kind).toBe('project-admin');
    expect(ev[0].status).toBe('ok');
    expect(ev[0].detail.action).toBe('disable');
    expect(ev[0].detail.actor).toMatchObject({ id: adminId, username: 'pc', role: 'admin' });   // 该 spec 的 admin 夹具用户名见 beforeAll
    expect('reason' in ev[0].detail).toBe(false);
  });

  it('重复停用不刷新时刻（幂等由 COALESCE 给出）', async () => {
    const t1 = (await row()).disabled_at as string;
    expect((await patch({ disabled: true })).status).toBe(200);
    expect((await row()).disabled_at as string).toBe(t1);
  });

  it('带 reason 停用（先恢复再停用）→ reason 只进审计 detail，projects 无 reason 列', async () => {
    await patch({ disabled: false });                       // 先恢复，使本次停用是真实状态迁移
    expect((await row()).disabled_at).toBeNull();
    expect((await patch({ disabled: true, disabledReason: '产品 EOL，不再维护' })).status).toBe(200);
    const ev = (await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='project-admin' ORDER BY id DESC LIMIT 1`, [pid],
    )) as Array<{ detail: Record<string, unknown> }>;
    expect(ev[0].detail.reason).toBe('产品 EOL，不再维护');
  });

  it('恢复 → disabled_at 置 NULL，审计 action=restore', async () => {
    expect((await patch({ disabled: false })).status).toBe(200);
    expect((await row()).disabled_at).toBeNull();
    const ev = (await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='project-admin' ORDER BY id DESC LIMIT 1`, [pid],
    )) as Array<{ detail: Record<string, unknown> }>;
    expect(ev[0].detail.action).toBe('restore');
  });

  it('项目管理员提交 disabled → 403 整体拒绝、disabled_at 不变', async () => {
    await patch({ disabled: true });
    const before = (await row()).disabled_at as string;
    const r = await request(app.getHttpServer()).patch(`/admin/projects/${pid}`)
      .set('Cookie', userCookie).send({ disabled: false, watchIntervalSec: 999 });
    expect(r.status).toBe(403);
    expect((await row()).disabled_at as string).toBe(before);   // 整体拒绝：同请求的配置字段也没落库
    expect((await row()).watch_interval_sec ?? null).not.toBe(999);
  });

  it('disabledReason 超过 200 字符 → 400 来自校验层（message 为数组且点名该字段）', async () => {
    expectRejected(await patch({ disabled: true, disabledReason: 'x'.repeat(201) }), 'disabledReason');
  });

  it('disabled 传非布尔 → 400 来自校验层', async () => {
    expectRejected(await patch({ disabled: 'yes' }), 'disabled');
  });
```

（用例在 `beforeAll` 里已建好的 `pid` 上跑；每条用例末尾不必清理 `disabled_at`，但**末条用例**请把项目恢复成启用态，避免污染同文件后续断言。）

- [x] **Step 3: 写 `sync-trigger.int.spec.ts` 的 409 / 恢复用例**

```ts
  const setDisabled = (v: boolean) => ds.query(`UPDATE projects SET disabled_at = ${v ? 'now()' : 'NULL'} WHERE id=$1`, [pid]);
  /** 该项目在队列里是否有 sync job（构造与文件 afterAll 同款） */
  const queued = async (): Promise<boolean> => {
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    const job = await q.getJob(syncJobId(pid)).catch(() => null);
    await q.close();
    return !!job;
  };
  /** 清掉该项目的残留 job。⚠ 必需：本文件前一条用例（「进行中重复触发 → jobId 仍唯一」）是**故意**
   *  让 job 留在队列里的（它断言 job 非空）。不先清空，「409 后零入队」永远读出 true，
   *  会把「闸门确实没入队」误判成失败。 */
  const drain = async (): Promise<void> => {
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    const job = await q.getJob(syncJobId(pid)).catch(() => null);
    if (job) await job.remove().catch(() => undefined);
    await q.close();
  };

  it('停用项目：import/sync/reindex 皆 409，且 409 之后队列里没有该项目的 sync job', async () => {
    await drain();   // 先清空（见 drain 注释）：此刻起队列对该项目为空
    await setDisabled(true);
    for (const path of ['import', 'sync', 'reindex']) {
      const r = await request(app.getHttpServer()).post(`/admin/projects/${pid}/${path}`).set('Cookie', adminCookie);
      expect(r.status, path).toBe(409);
      expect(String(r.body.message)).toContain('项目已停用');
    }
    // 闸门在 enqueueSync **之前** ⇒ 三次 409 一个 job 都没产生（把 assertEnabled 挪进 enqueueSync 会立刻变红）
    expect(await queued()).toBe(false);
    await setDisabled(false);
  });

  it('停用项目：GET :id/events 仍 200（同步状态与历史可读，含停用/恢复审计行）', async () => {
    await setDisabled(true);
    const r = await request(app.getHttpServer()).get(`/admin/projects/${pid}/events?limit=10`).set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body)).toBe(true);
    await setDisabled(false);
  });

  it('恢复后同样的触发恢复正常受理（202）', async () => {
    await setDisabled(false);
    const r = await request(app.getHttpServer()).post(`/admin/projects/${pid}/import`).set('Cookie', adminCookie);
    expect(r.status).toBe(202);
    expect(r.body.jobId).toBe(syncJobId(pid));
  });

  it('停用项目：GET /projects/:id/commits syncing=false 且零入队（D9 守卫）', async () => {
    await setDisabled(true);
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits`).set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.body.syncing).toBe(false);
    await drain();   // 上一条「恢复后 202」用例会真的入队，不清掉就读不出「零入队」
    expect(await queued()).toBe(false);
    await setDisabled(false);
  });
```

**注意（本计划新发现）**：本文件的 `it-trig` 夹具 `svn_url = https://svn.example/t` **不可达** ⇒ `headRev` 返回 `null` ⇒ 上一条用例的 `syncing=false` 是**平凡通过**，并未真正走到 D9 守卫的分支。因此必须补 Step 4。

- [x] **Step 4: 在 `history-commits.int.spec.ts` 补 D9 的**真**用例**（该文件已有可用的 svn 夹具与滞后场景 `缓存 max(rev)=1 < HEAD=2 → syncing=true`，line 124）

```ts
  it('停用项目：滞后分支被 D9 守卫关闭 → syncing=false 且不入队（asOf 仍返回）', async () => {
    await ds.query(`UPDATE projects SET disabled_at = now() WHERE id=$1`, [pid2]);   // pid2 = 该文件里滞后的那个项目
    const r = await request(app.getHttpServer()).get(`/projects/${pid2}/commits`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.syncing).toBe(false);
    expect(r.body.asOf).toBeTruthy();
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    expect(await q.getJob(syncJobId(pid2))).toBeFalsy();
    await q.close();
    await ds.query(`UPDATE projects SET disabled_at = NULL WHERE id=$1`, [pid2]);   // 复原，避免影响同文件其他用例
  });
```

（变量名按该文件既有命名对齐——先看它的 `beforeAll` 里滞后项目叫什么、cookie 变量叫什么，再落笔；不要新造夹具。）

- [x] **Step 5: 跑三支集成测试**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && KB_IT=1 pnpm exec vitest run apps/api/test/projects-config.int.spec.ts apps/api/test/sync-trigger.int.spec.ts apps/api/test/history-commits.int.spec.ts --no-file-parallelism
```

Expected: 全绿。若 409 用例失败且返回 202 ⇒ `assertEnabled` 没被执行（检查是否插在 `enqueueSync` 之前）；若 403 用例里 `watch_interval_sec` 变成了 999 ⇒ 前置闸门位置被挪到了 SET 构造之后。

- [x] **Step 6: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/api/src/history/history.service.ts apps/api/test/projects-config.int.spec.ts apps/api/test/sync-trigger.int.spec.ts apps/api/test/history-commits.int.spec.ts && git commit -m "feat(api): 读时回源收口（D9）+ 停用/恢复集成测试"
```

---

## 第 3 组：worker（真正停轮询）

### Task 3.1 调度侧过滤：`reconcileAll` / `reconcileProject` 跳过停用行

**Files:**
- Modify: `apps/worker/src/watch/watch-scheduler.service.ts`（import 第 3 行；`reconcileAll` 第 146 行；`reconcileProject` 第 163 行）
- Test: `apps/worker/src/watch/watch-scheduler.spec.ts`（既有 `makeDs(rows)` 夹具已脚本化 DataSource，扩展它即可）

**Interfaces:**
- Consumes: Task 1.2 的 `ProjectEntity.disabledAt`
- Produces: 停用项目**不进** `desired` ⇒ `reconcile` 第 1 步按 key `removeJobScheduler('watch:<id>')` **真正撤销**既有重复调度

- [x] **Step 1: 写失败用例**（`watch-scheduler.spec.ts`，与既有对账用例同组）

已读核对（照抄事实，别按直觉改）：`makeDs(rows)` 的 `find(opts)` 把 opts 记进 `queries` 后**无条件返回全表行、不解析 `where`**；服务句柄是 `const { svc } = makeService(...)`（**不是** `service`）；预置调度用既有 `seed(key, every)`；`state.removed` / `state.upserts` / `state.schedulers` 由文件顶部的 `vi.mock('bullmq')` 记账，`beforeEach` 会清空它们。因此下面两条用例分别钉「查询契约」与「撤销效应」：

```ts
  it('reconcileAll：对账查询只取未停用行（where.disabledAt 是 IsNull 判定）', async () => {
    // ⚠ 本文件的 makeDs.find 是**不透传 where** 的假实现：它只把 opts 记进 queries、无条件回全表行。
    // 所以「过滤」只能断言在**查询契约**上：服务确实向 DB 要了「仅未停用」这一条约束。
    const { svc, queries } = makeService([{ id: 4, watchIntervalSec: null }]);
    await svc.syncSchedules();
    const findOpts = queries[0] as { where?: { disabledAt?: { type?: string } } };
    expect(findOpts.where?.disabledAt?.type).toBe('isNull');
  });

  it('reconcileAll：DB 不再返回的（含已停用）项目，其既有 watch:<id> 调度被 removeJobScheduler 撤销', async () => {
    const { svc } = makeService([{ id: 4, watchIntervalSec: null }]);   // 只回启用行 = 过滤后的期望集合
    seed('watch:4', 60_000);                                            // 4 号在期望集合里 → 保留
    seed('watch:6', 60_000);                                            // 6 号已停用 → 不在期望集合里 → 撤销
    await svc.syncSchedules();
    expect(state.removed).toContain('watch:6');
    expect(state.removed).not.toContain('watch:4');
    expect(state.removed).not.toContain('wake-scan');                   // 全局唤醒扫描无项目维度，不受影响
  });
```

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/watch/watch-scheduler.spec.ts`
Expected: 用例 1 **FAIL**（`find` 的 opts 里还没有 `where.disabledAt`，读出的 `type` 是 `undefined`）；用例 2 是**回归钉子**——改前也 PASS（它只依赖「期望集合来自 DB」这个既有语义），它防的是将来有人把停用行重新塞回 `desired`。

- [x] **Step 2: import 加 `IsNull`**

```ts
import { IsNull, type DataSource } from 'typeorm';
```

- [x] **Step 3: `reconcileAll` 加 where 过滤**

```ts
    const rows = await this.ds.getRepository(ProjectEntity).find({
      // project-disable：停用项目不参与轮询。过滤掉即「真正撤销」——reconcile 第 1 步会把
      // desired 中缺失的 managed scheduler 按 key removeJobScheduler 掉（不是「跑了再跳过」）。
      where: { disabledAt: IsNull() },
      select: { id: true, watchIntervalSec: true },
      order: { id: 'ASC' },
    });
```

- [x] **Step 4: `reconcileProject` 加 where 过滤**（与「项目已删」同一分支：未命中即无需调度，reconcile 会清残留）

```ts
    const row = await this.ds.getRepository(ProjectEntity).findOne({
      where: { id: projectId, disabledAt: IsNull() },
      select: { id: true, watchIntervalSec: true },
    });
```

- [x] **Step 5: 跑测试**

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/watch/watch-scheduler.spec.ts`
Expected: PASS（含既有全部对账用例回归）。

- [x] **Step 6: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/worker/src/watch/watch-scheduler.service.ts apps/worker/src/watch/watch-scheduler.spec.ts && git commit -m "feat(worker): 调度对账跳过已停用项目"
```

### Task 3.2 轮次入口闸门：`runProjectWatch` 早退（定时轮询与 hook 唤醒同受约束）

**Files:**
- Modify: `apps/worker/src/watch/watch.processor.ts`（`runProjectWatch` 第 153–176 行）
- Test: `apps/worker/src/watch/watch.processor.spec.ts`（既有 `makeProcessor({ snapshots: [...] })` 脚本化 repo 与 `audits()` 断言工具）

**Interfaces:**
- Consumes: Task 1.2 的 `ProjectEntity.disabledAt`
- Produces: `watch/info{phase:'skip', skip:'disabled'}` 审计行 + 空轮 `{revisions:[],batchId:null}`；**零** `sync.process` 调用

- [x] **Step 1: 写失败用例**（`watch.processor.spec.ts`；`snapshots` 第一条即入口读回的行）

```ts
  it('停用项目：入口闸门返回空轮、零次 sync.process、写 watch/info{phase:skip,skip:disabled}', async () => {
    const { processor, sync, audits } = makeProcessor({ snapshots: [{ disabledAt: new Date() }] });
    const r = await processor.runProjectWatch(7);
    expect(r).toEqual({ revisions: [], batchId: null });
    expect(sync.process).not.toHaveBeenCalled();
    expect(audits().some((a) => a.status === 'info' && a.detail.phase === 'skip' && a.detail.skip === 'disabled')).toBe(true);
  });

  it('停用优先于 syncing：status=syncing + 已停用 ⇒ 走 disabled，不写 already-syncing', async () => {
    const { processor, sync, audits } = makeProcessor({ snapshots: [{ status: 'syncing', disabledAt: new Date() }] });
    await processor.runProjectWatch(7);
    expect(sync.process).not.toHaveBeenCalled();
    expect(audits().some((a) => a.detail.skip === 'already-syncing')).toBe(false);
    expect(audits().some((a) => a.detail.skip === 'disabled')).toBe(true);
  });
```

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/watch/watch.processor.spec.ts`
Expected: FAIL（第一条：闸门不存在 ⇒ 会走到咨询锁与 `sync.process`；第二条同上）。

- [x] **Step 2: 入口读回 `disabledAt`**

```ts
    const project = await repo.findOne({
      where: { id: projectId },
      select: { id: true, status: true, lastSyncedRev: true, updatedAt: true, disabledAt: true },
    });
    if (!project) throw new Error(`项目 ${projectId} 不存在，无法执行提交监听`);
```

- [x] **Step 3: 插闸门**（`if (!project) throw ...` 之后、**syncing 守卫之前**）

```ts
    // ⓪ project-disable 闸门：位置在 syncing 守卫**之前**、咨询锁**之前**。
    //    为什么不可省（调度移除只省成本，正确性靠这里）：① 撤调度与在途 job 之间有窗口，
    //    已入队的 project-watch/watch-now 仍会跑；② hook 唤醒的项目 id 来自 Redis 键，永不经 DB 过滤；
    //    ③ 运维手改 DB 或局部回滚调度时。三条都退化为「一次空轮 + 一条 skip 审计」。
    //    为什么返回空轮而不是抛错：抛错会走 on('failed') 的终态化（置 status=error + 给 admin 告警），
    //    把「正常停用」误报成故障。为什么在守卫之前：停用项目不再刷 already-syncing/takeover 噪声。
    if (project.disabledAt) {
      await writeAudit(this.ds, projectId, 'watch', 'info', { phase: 'skip', skip: 'disabled' });
      return emptyRound();
    }
```

- [x] **Step 4: 跑测试**

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/watch/watch.processor.spec.ts`
Expected: PASS（含既有租约/接管/失败终态用例回归）。

- [x] **Step 5: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/worker/src/watch/watch.processor.ts apps/worker/src/watch/watch.processor.spec.ts && git commit -m "feat(worker): runProjectWatch 入口停用闸门"
```

### Task 3.3 评审超时静默：`TimeoutProcessor.run` 停用早退

**Files:**
- Modify: `apps/worker/src/review/timeout.processor.ts`（`TimeoutRow` 第 13–20 行；`review()` 第 106–111 行；`run()` 第 63 行之后）
- Test: `apps/worker/src/review/timeout.processor.spec.ts`（`ROW` 夹具 + `makeProcessor({ row })`）

**Interfaces:**
- Consumes: `projects.disabled_at`（经 `review()` 的 `JOIN projects p` 投影）
- Produces: 停用项目下 remind/escalate **零** `notifyUsers`、**零**审计、**零** `reviews` 写入（含不写 `timeout-escalated` 去重行）

- [x] **Step 1: 夹具补必填字段 + 写失败用例**

`ROW` 加 `disabled_at: null`（Step F3）：

```ts
const ROW = { id: 21, project_id: 1, revision: 301, status: 'reviewing', assignee_ids: [7, 8, 9], project_name: 'p', disabled_at: null };
```

新增用例：

```ts
  it('停用项目：remind 与 escalate 皆不通知、不写审计、评审状态不变', async () => {
    for (const escalate of [false, true]) {
      const p = makeProcessor({ row: { ...ROW, disabled_at: new Date() }, voted: [8] });
      await p.proc.run(21, escalate);
      expect(p.notify.notifyUsers).not.toHaveBeenCalled();
      expect(p.audits).toHaveLength(0);
    }
  });

  it('未停用路径回归不变：remind 照常只催未表态者', async () => {
    const p = makeProcessor({ voted: [8] });
    await p.proc.run(21, false);
    expect(p.notified.map((n) => n.userIds)).toEqual([[7, 9]]);
  });
```

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/review/timeout.processor.spec.ts`
Expected: FAIL（fake SQL 里 `p.disabled_at` 未被投影、`run` 也无静默分支）。

- [x] **Step 2: `TimeoutRow` 加必填字段**

```ts
interface TimeoutRow {
  id: number;
  project_id: number;
  revision: number;
  status: ReviewStatus;
  assignee_ids: number[];
  project_name: string;
  /** project-disable：项目停用时刻；非空 ⇒ 本项目已停用，超时提醒/升级静默 */
  disabled_at: Date | null;
}
```

- [x] **Step 3: `review()` 投影加列**

```ts
      `SELECT r.id, r.project_id, r.revision, r.status, r.assignee_ids, p.name AS project_name, p.disabled_at
         FROM reviews r JOIN projects p ON p.id = r.project_id
        WHERE r.id=$1`,
```

- [x] **Step 4: `run()` 加静默早退**（紧接 `if (TERMINAL.includes(row.status)) return;` 之后）

```ts
    // project-disable（D6）：停用项目的超时提醒/升级静默。位置在两个更强的早退（!row / 终态）之后、
    // 任何 notify/audit 之前 ⇒ 零副作用。**绝不改评审状态**：只有人的表态能定稿（与 AI 同口径）。
    // **不写审计**（否则每次超时都往时间线丢噪声）——副作用是升级去重键不落，恢复后升级会重新完整触发一次
    // 提醒，这正是期望行为（恢复后重新计时提醒是对的，见 design §5）。
    if (row.disabled_at) {
      logInfo('review-timeout', `项目 ${row.project_id} 已停用，跳过${escalate ? '升级' : ''}提醒（评审 ${reviewId}）`);
      return;
    }
```

- [x] **Step 5: 跑测试**

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/review/timeout.processor.spec.ts`
Expected: PASS（既有 remind/escalate/终态回归不变）。

- [x] **Step 6: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/worker/src/review/timeout.processor.ts apps/worker/src/review/timeout.processor.spec.ts && git commit -m "feat(worker): 停用项目评审超时静默（不改评审状态）"
```

### Task 3.4 worker 测试收口：三支 spec 的边界与回归

**Files:**
- Test: `apps/worker/src/watch/watch-scheduler.spec.ts`、`apps/worker/src/watch/watch.processor.spec.ts`、`apps/worker/src/review/timeout.processor.spec.ts`

**Interfaces:**
- Consumes: Task 3.1–3.3 的实现
- Produces: design §6 的三行 worker 断言集合齐（含**负向**断言：零 `sync.process`、停用优先于 syncing、评审状态不变）

- [x] **Step 1: 补齐 `watch.processor.spec.ts` 的 hook 唤醒路径用例**（唤醒路径不产生同步轮次）

```ts
  it('hook 唤醒路径：提升照常发生，但提升出的那一轮在闸门处空转', async () => {
    // 装配照本文件既有 runWakeScan 用例（spec:494 那段：makeProcessor({}, { redisKeys: [...] })）
    const key = `${HOOK_WAKE_KEY_PREFIX}7`;
    const { processor, sync, audits, watchAdds, redis } = makeProcessor(
      { snapshots: [{ disabledAt: new Date() }] },   // 入口读回的行：已停用
      { redisKeys: [key] },
    );

    await processor.runWakeScan();
    // 唤醒这一层不判停用（项目 id 来自 Redis 键，永不经 DB 过滤）——它照常提升为 watch job
    expect(watchAdds.map((a) => a.data)).toEqual([{ projectId: 7 }]);
    expect(new Set(redis.deleted)).toEqual(new Set([key]));   // 唤醒键被消费（不残留）

    await processor.runProjectWatch(7);                       // 提升出的那一轮落到闸门
    expect(sync.process).not.toHaveBeenCalled();              // ⇒ 零同步、零游标推进
    expect(audits().some((a) => a.detail.skip === 'disabled')).toBe(true);
  });
```

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/watch/watch.processor.spec.ts`
Expected: PASS。

- [x] **Step 2: 补一条「恢复即自动恢复」的对账用例（进程无重启语义）**

在 `watch-scheduler.spec.ts` 里断言：同一实例上先跑一次「过滤后无该行」的对账（撤销 `watch:6`），再把启用行喂回去跑第二次 —— `watch:6` 被重新 upsert（`state.upserts` 里出现 `id === 'watch:6'`）。这钉住「无需重启 worker，一个对账周期内自愈」（delta spec 的「恢复后自动恢复轮询」）。

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/watch/watch-scheduler.spec.ts`
Expected: PASS。

- [x] **Step 3: 跑三支 spec + 全量单测**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/worker/src/watch/watch-scheduler.spec.ts apps/worker/src/watch/watch.processor.spec.ts apps/worker/src/review/timeout.processor.spec.ts && pnpm test:unit
```

Expected: 全绿。

- [x] **Step 4: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/worker/src/watch/watch-scheduler.spec.ts apps/worker/src/watch/watch.processor.spec.ts && git commit -m "test(worker): 停用闸门边界与恢复自愈用例收口"
```

---

## 第 4 组：web 管理端

### Task 4.1 列表页：维护状态列 + 默认折叠 + 「已停用（N）」切换

**Files:**
- Modify: `apps/web/src/views/ProjectListView.vue`（模板表格列与分组；`groups` computed 第 53 行；`trigger` 不变；script 加 `expandedDisabled`/`rowsOf`/`toggleDisabled`）

**Interfaces:**
- Consumes: `ProjectViewDto.disabledAt`（Task 1.3）
- Produces: 行集 = `active` ∪（展开时 `disabled`）；**不碰** `StatusBadge` 那两列（同步状态是正交维度，塞进去会覆盖真实状态）

- [x] **Step 1: `groups` computed 改形状为 `{ product, active, disabled }`**（admin 与 user 两条分支都要处理）

```ts
const groups = computed(() => {
  const shape = (product: ProductViewDto, list: ProjectViewDto[]) => ({
    product,
    active: list.filter((x) => !x.disabledAt),
    disabled: list.filter((x) => !!x.disabledAt),
  });
  if (isAdmin.value) {
    return products.value.map((p) => shape(p, projects.value.filter((x) => x.productSlug === p.slug)));
  }
  const bySlug = new Map<string, ProjectViewDto[]>();
  for (const proj of projects.value) {
    const list = bySlug.get(proj.productSlug) ?? [];
    list.push(proj);
    bySlug.set(proj.productSlug, list);
  }
  return [...bySlug.entries()].map(([slug, ps]) => shape({ slug, name: slug } as ProductViewDto, ps));
});

/** 停用行默认折叠；展开态按产品 slug 记（HMR/轮询刷新后保持） */
const expandedDisabled = ref<Set<string>>(new Set());
function rowsOf(g: { active: ProjectViewDto[]; disabled: ProjectViewDto[] }): ProjectViewDto[] {
  return expandedDisabled.value.has(g.product.slug) ? [...g.active, ...g.disabled] : [...g.active];
}
function toggleDisabled(slug: string): void {
  const next = new Set(expandedDisabled.value);
  next.has(slug) ? next.delete(slug) : next.add(slug);
  expandedDisabled.value = next;
}
```

- [x] **Step 2: 模板接上分组头切换按钮与行集**

```html
    <section v-for="g in groups" :key="g.product.slug" class="kb-card group">
      <div class="group-head">
        <h3 class="group-title">{{ g.product.name }}</h3>
        <span class="slug">{{ g.product.slug }}</span>
        <span style="flex: 1"></span>
        <!-- 文案**必须带数字**：否则折叠会被读成「项目被删」 -->
        <el-button v-if="g.disabled.length" text size="small" @click="toggleDisabled(g.product.slug)">
          已停用（{{ g.disabled.length }}）{{ expandedDisabled.has(g.product.slug) ? '收起' : '展开' }}
        </el-button>
      </div>
      <el-table :data="rowsOf(g)" size="small">
```

（`ProjectListView.vue` 的 scoped 样式里**没有** `.spacer` 规则——该规则只在 ProjectDetailView/SettingsView 等文件里；所以用行内 `flex: 1`，不必新增类。`.group-head` 已是 `display: flex; align-items: baseline`。）

- [x] **Step 3: 加「维护状态」列 + 停用行同步按钮条件**

在「索引」列之后插入：

```html
        <el-table-column label="维护状态" width="110">
          <template #default="{ row }">
            <el-tag v-if="row.disabledAt" type="info" size="small">已停用</el-tag>
            <span v-else>—</span>
          </template>
        </el-table-column>
```

「操作」列里的同步按钮改为（`v-if` 放在最前，后端 409 兜底）：

```html
            <el-button v-if="!row.disabledAt" size="small" @click="trigger(row, 'sync')">同步</el-button>
            <el-button v-else size="small" disabled>同步</el-button>
```

- [x] **Step 4: 空态判据改为按项目数**（原 `v-if="!groups.length"` 在「全停用且折叠」时会误显空态）

```html
    <div v-if="!projects.length" class="kb-card">
      <el-empty description="暂无项目" />
    </div>
```

- [x] **Step 5: 构建验证（模板类型由 vue-tsc 把守）**

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm --filter @kb/web build`
Expected: 全绿。**注意**：此刻 `project-entry-wiring.spec.ts` 的同步按钮逐字断言会失败 —— 在 Task 4.3 修（Step F4 已登记，属预期）。

- [x] **Step 6: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/web/src/views/ProjectListView.vue && git commit -m "feat(web): 项目列表加维护状态列与已停用折叠"
```

### Task 4.2 详情页：停用横幅 + 「维护状态」段（admin-only）+ PATCH helper

**Files:**
- Modify: `apps/web/src/api.ts`（`ProjectView` 第 18 行；与 `updateProjectAiConfig` 第 181 行并列新增 `setProjectDisabled`）
- Modify: `apps/web/src/views/ProjectDetailView.vue`（模板：PageHeader 之后加横幅、管理卡内加段、同步/重建索引按钮禁用；script：import、`disableSaving`、两个动作函数）

**Interfaces:**
- Consumes: `p.disabledAt`（Task 1.3 的响应字段）
- Produces: `setProjectDisabled(projectId, disabled, reason?)` —— 打 `PATCH /admin/projects/:id`

- [x] **Step 1: web `ProjectView` 加字段**（`apps/web/src/api.ts` 第 18 行，接口行尾 `}` 前）

```ts
export interface ProjectView { /* …既有字段… */ errorMsg: string | null; workdir: string; disabledAt: string | null }
```

- [x] **Step 2: 加 PATCH helper**（紧邻 `updateProjectAiConfig`）

```ts
/** project-disable：停用（true）/ 恢复（false）。停用原因可选，≤200 字符，**只进服务端审计 detail**。 */
export function setProjectDisabled(projectId: number, disabled: boolean, reason?: string): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, {
    disabled,
    ...(disabled && reason ? { disabledReason: reason } : {}),
  }).then((r) => r.data);
}
```

- [x] **Step 3: 详情页横幅**（`.detail` 内、`<PageHeader>` 之后、`<div class="repo-layout">` 之前）

```html
    <!-- project-disable：所有可读者都该看到（**不依赖 canManage**）——数据仍可读，只是不再维护 -->
    <el-alert
      v-if="p.disabledAt"
      type="warning"
      class="gap"
      :closable="false"
      :title="`该项目已停用（${new Date(p.disabledAt).toLocaleDateString('zh-CN')}），已停止轮询与同步；历史、检索与问答仍可读`"
    />
```

- [x] **Step 4: 管理卡内加「维护状态」段**（门控 `isAdmin`，**不是** `canManage`：项目管理员停用会被后端 `INFRA_FIELDS` 403，UI 提前隐藏避免「看着能点却必失败」）

放在管理卡第一段（同步/重建索引）之前：

```html
          <!-- project-disable：维护状态（**仅 admin**）。项目管理员不得停用（后端 INFRA_FIELDS 403） -->
          <div v-if="isAdmin" class="ai-settings">
            <div class="ai-settings-title">维护状态</div>
            <div class="ai-settings-row">
              <span class="loc">{{ p.disabledAt ? '已停用' : '运行中' }}</span>
              <el-button v-if="!p.disabledAt" size="small" type="warning" :loading="disableSaving" @click="disableProject">停用</el-button>
              <el-button v-else size="small" type="primary" :loading="disableSaving" @click="restoreProject">恢复</el-button>
            </div>
            <div class="loc ai-settings-hint">停用 = 停止轮询、hook 唤醒、手动触发与评审超时提醒；数据与历史保留，恢复后一个对账周期内自动恢复</div>
          </div>
```

- [x] **Step 5: 停用时把同卡同步/重建索引按钮置灰**（后端已 409 兜底，UI 层避免无谓失败）

```html
            <el-button size="small" :disabled="!!p.disabledAt" @click="trigger('sync')">同步</el-button>
            <el-button size="small" :disabled="!!p.disabledAt" @click="trigger('reindex')">重建索引</el-button>
```

- [x] **Step 6: script 加动作**（两处 import 改动 + 两个函数）

  1. 第 3 行 `import { ElMessage } from 'element-plus';` → `import { ElMessage, ElMessageBox } from 'element-plus';`（该文件现在**没有** `ElMessageBox`，不补会编译失败）
  2. `../api` 的具名 import 列表里补 `setProjectDisabled`
  3. 在 `trigger()` 附近加下面两个函数（`p` 是 `ProjectViewDto` ⇒ `p.disabledAt` 由 Task 1.3 定型；`refresh()` 已存在，直接复用）

```ts
const disableSaving = ref(false);

/** 停用：原因可选（≤200 字符）；取消即放弃，不发请求 */
async function disableProject(): Promise<void> {
  let reason = '';
  try {
    const r = await ElMessageBox.prompt('停用原因（可选，仅记录进审计）', '停用项目', {
      inputPlaceholder: '停用原因（可选，仅记录进审计）',
      inputValidator: (v: string) => !v || v.length <= 200 || '最多 200 字符',
      confirmButtonText: '停用',
      cancelButtonText: '取消',
    });
    reason = (r.value ?? '').trim();
  } catch {
    return;   // 取消
  }
  disableSaving.value = true;
  try {
    await setProjectDisabled(Number(id), true, reason || undefined);
    ElMessage.success('已停用：不再轮询与同步');
    await refresh();
  } catch {
    ElMessage.error('停用失败（需要管理员权限）');
  } finally {
    disableSaving.value = false;
  }
}

/** 恢复：说明「一个对账周期内自动恢复轮询；停用期间积累的提交会作为一批处理」 */
async function restoreProject(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '恢复后一个对账周期内自动恢复轮询；停用期间积累的提交会作为一批处理（可能一次性产生较多通知与评审）。',
      '恢复项目',
      { confirmButtonText: '恢复', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  disableSaving.value = true;
  try {
    await setProjectDisabled(Number(id), false);
    ElMessage.success('已恢复：一个对账周期内自动恢复轮询');
    await refresh();
  } catch {
    ElMessage.error('恢复失败（需要管理员权限）');
  } finally {
    disableSaving.value = false;
  }
}
```

- [x] **Step 7: 构建验证**

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm --filter @kb/web build`
Expected: 全绿（`vue-tsc` 会把 `p.disabledAt` 的类型与 `ElMessageBox` 的 import 问题当场报出）。

- [x] **Step 8: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add apps/web/src/api.ts apps/web/src/views/ProjectDetailView.vue && git commit -m "feat(web): 项目详情页停用/恢复（admin-only）与停用横幅"
```

### Task 4.3 web：QA 文案、接线 spec（含 `project-entry-wiring.spec.ts` 修正）

**Files:**
- Modify: `packages/shared/src/qa-events.ts`（`QaNoticeKind` 第 16 行；`notice` 变体）
- Modify: `apps/api/src/qa/qa.service.ts`（`answer()` 内 `assertIndexReady(row)` 之后）
- Modify: `apps/web/src/views/qa-view-model.ts`（`applyNotice` 第 92 行）
- Test: `apps/web/src/views/qa-view-model.spec.ts`（扩展）
- Create: `apps/web/src/views/__tests__/project-list-wiring.spec.ts`
- Modify: `apps/web/src/views/project-entry-wiring.spec.ts`（同步按钮断言放宽，见 Step F4）

**Interfaces:**
- Consumes: Task 1.4 的 `ProjectRow.disabled_at?`
- Produces: `QaNoticeKind` 新值 `'project-disabled'` + `notice.data.disabledAt?: string`；`applyNotice` 文案「该项目已停用（不再维护），知识库内容可能滞后，回答仅供参考」（**不带日期**，避免时区歧义）

- [x] **Step 1: 写失败用例（qa 文案 + notice 先于 meta）**

在 `qa-view-model.spec.ts` 的 notice 用例组内追加：

```ts
  it('notice project-disabled → 出停用提示条（与既有两个 kind 各一条，不互相吞）', () => {
    let st = applyEvent(createTurn(), { event: 'notice', data: { kind: 'project-disabled', disabledAt: '2026-10-16T00:00:00.000Z' } });
    expect(st.notices).toHaveLength(1);
    expect(st.notices[0]).toContain('该项目已停用');
    expect(st.notices[0]).toContain('仅供参考');
    st = applyEvent(st, { event: 'notice', data: { kind: 'truncated-context' } });
    expect(st.notices).toHaveLength(2);   // 不是互斥分支
  });

  it('notice 先于 meta 到达仍可渲染（事件序容忍 notice 提前）', () => {
    // META_NORMAL 是本 describe（'回合状态机'，spec:81）里已有的常量，直接用，别再造一份
    const st = applyEvent(applyEvent(createTurn(), { event: 'notice', data: { kind: 'project-disabled' } }),
      { event: 'meta', data: { ...META_NORMAL } });
    expect(st.notices).toHaveLength(1);
    expect(st.status).toBe('streaming');
  });
```

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/web/src/views/qa-view-model.spec.ts`
Expected: FAIL（`'project-disabled'` 落到 else 分支 ⇒ 文案变成「上下文超出预算已被截断」）。

- [x] **Step 2: shared 契约加值**

```ts
/** 提示类别：答案中被剥离的「无法访问代码库」类句式 / 上下文被截断 / 项目已停用（project-disable） */
export type QaNoticeKind = 'stripped-sentence' | 'truncated-context' | 'project-disabled';
```

notice 事件变体（向后兼容：既有两个 kind 不带 `disabledAt`）：

```ts
  | { event: 'notice'; data: { kind: QaNoticeKind; symbol?: string; disabledAt?: string } }
```

- [x] **Step 3: `qa.service` 发 notice**（`const row = await getProjectRowCore(ds, projectId); assertIndexReady(row);` 之后、`const workdir = workdirOf(row);` 之前）

```ts
    // project-disable：停用只标注不拦截。位置在 assertIndexReady 之后、**任何 return 分支之前** ⇒
    // 覆盖全部五条出口（重复短路回放 / 缓存回放 / 检索零命中「未找到」/ 降级 / 正常）。
    // 事件顺序：notice 允许先于 meta 到达——消费端 applyNotice 只 append 到 notices 列表，与 meta 无依赖
    // （qa-view-model.spec.ts 钉住这一点）。不往 prompt 追加停用声明：prompt 承载「不臆测」语义，
    // 加停用声明会诱导模型自我设限；标注归 UI 层（design D5）。
    if (row.disabled_at) {
      write({ event: 'notice', data: { kind: 'project-disabled', disabledAt: new Date(row.disabled_at).toISOString() } });
    }
```

- [x] **Step 4: 前端文案映射**（`applyNotice` 内，`stripped-sentence` 分支之后、兜底「截断」文案之前）

```ts
/** notice 事件归约：stripped-sentence 计入剥离计数，truncated-context 只出提示，project-disabled 只出标注 */
function applyNotice(state: QaTurnState, kind: QaNoticeKind, symbol: string | undefined): QaTurnState {
  if (kind === 'stripped-sentence') {
    /* …既有分支一字不动… */
  }
  if (kind === 'project-disabled') {
    // 文案不带日期：避免时区歧义；disabledAt 留给未来更精确的展示
    return { ...state, notices: [...state.notices, '该项目已停用（不再维护），知识库内容可能滞后，回答仅供参考'] };
  }
  return { ...state, notices: [...state.notices, '上下文超出预算已被截断，回答可能不完整'] };
}
```

- [x] **Step 5: 新建接线 spec** `apps/web/src/views/__tests__/project-list-wiring.spec.ts`（源码文本断言，与 `project-entry-wiring.spec.ts` 同族；注意本文件在 `__tests__/` 子目录 ⇒ 路径要 `join(__dirname, '..', 'ProjectListView.vue')`）

```ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 列表/详情页「停用」接线（project-disable）：
 *   .vue 不做渲染单测（vue-tsc 是模板类型唯一防线），接线纪律由本文件把守
 *   （理由与先例见 project-entry-wiring.spec.ts 文件头）。
 */
describe('项目列表：维护状态列与已停用折叠', () => {
  const listSrc = readFileSync(join(__dirname, '..', 'ProjectListView.vue'), 'utf8');

  it('存在「维护状态」列，用 el-tag 标已停用，且不复用 StatusBadge（同步状态是正交维度）', () => {
    expect(listSrc).toContain('label="维护状态"');
    expect(listSrc).toContain('已停用');
    expect(listSrc).toMatch(/<el-tag v-if="row\.disabledAt" type="info" size="small">已停用<\/el-tag>/);
    expect(listSrc).not.toMatch(/<StatusBadge :status="row\.disabledAt"/);
  });

  it('折叠切换按钮文案带数字（否则会被读成「项目被删」）', () => {
    expect(listSrc).toContain('已停用（{{ g.disabled.length }}）');
    expect(listSrc).toContain('toggleDisabled');
  });

  it('停用行的同步按钮被条件收窄（后端 409 兜底）', () => {
    expect(listSrc).toContain("v-if=\"!row.disabledAt\"");
    expect(listSrc).toContain("trigger(row, 'sync')");
  });
});

describe('项目详情：停用段受 isAdmin 门控、横幅对全员可见', () => {
  const detailSrc = readFileSync(join(__dirname, '..', 'ProjectDetailView.vue'), 'utf8');

  it('维护状态段门控 isAdmin（项目管理员停用会被后端 403 ⇒ UI 提前隐藏）', () => {
    expect(detailSrc).toMatch(/<div v-if="isAdmin" class="ai-settings">\s*<div class="ai-settings-title">维护状态<\/div>/);
  });

  it('停用横幅对可读者全员渲染（不依赖 canManage）', () => {
    expect(detailSrc).toMatch(/<el-alert\s+v-if="p\.disabledAt"/);
    expect(detailSrc).toContain('已停止轮询与同步');
  });

  it('停用时同步/重建索引按钮置灰', () => {
    expect(detailSrc).toContain(':disabled="!!p.disabledAt"');
  });
});
```

- [x] **Step 6: 修正 `project-entry-wiring.spec.ts` 的两条断言**（Task 4.1 给同步按钮加了 `v-if`；Task 4.2 给详情页加了唯一一处 `v-if="isAdmin"`）

改动一：`describe('项目列表详情入口（全员）')` 里**只**放宽同步按钮那一条，其余断言一字不动（尤其**保留** `.not.toMatch(/<template v-if="isAdmin">/)`，它防整组 isAdmin 包裹的回退）：

```ts
  it('导入保持 admin-only；同步对全员渲染（停用行由 v-if 收窄，后端 409 兜底）', () => {
    expect(listSrc).toMatch(/<el-button v-if="isAdmin" size="small" @click="trigger\(row, 'import'\)">导入<\/el-button>/);
    expect(listSrc).toContain("trigger(row, 'sync')");
    expect(listSrc).toContain('v-if="!row.disabledAt"');
    expect(listSrc).not.toMatch(/<template v-if="isAdmin">/);   // 保留：不回到整组包裹
  });
```

改动二：`describe('管理面委托接线（project-admin-delegation）')` 里把 `expect(detailSrc).not.toMatch(/v-if="isAdmin"/)` 改成「**恰好一处**，且就是维护状态段」：

```ts
  it('详情页判定收敛到 canManage，isAdmin 只用于维护状态段', () => {
    expect(detailSrc).toMatch(/const canManage = computed\(\(\) => isAdmin\.value \|\| !!p\.value\);/);
    // design §3.11：项目管理员停用会被后端 INFRA_FIELDS 403 ⇒ UI 提前隐藏 ⇒ 详情页唯一一处 isAdmin 门控
    expect(detailSrc.match(/v-if="isAdmin"/g)?.length).toBe(1);
    expect(detailSrc).toMatch(/v-if="isAdmin"[^>]*>\s*<div class="ai-settings-title">维护状态/);
  });
```

同一 describe 里 `<[a-z-]+ v-if="canManage"` 的计数断言**仍是 5**（不动 canManage 门控）、`listSrc` 的**导入**按钮断言仍成立（导入保持 `v-if="isAdmin"`）、「详情」按钮的 tag 断言（`router.push(...)`）本 change 不碰 ⇒ 这三条**都不动**。

- [x] **Step 7: 跑 web 单测 + 构建**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm exec vitest run apps/web/src/views && pnpm --filter @kb/web build
```

Expected: 全绿（含 `qa-view-model.spec.ts`、新 `__tests__/project-list-wiring.spec.ts`、修好的 `project-entry-wiring.spec.ts`）。

- [x] **Step 8: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add packages/shared/src/qa-events.ts apps/api/src/qa/qa.service.ts apps/web/src/views/qa-view-model.ts apps/web/src/views/qa-view-model.spec.ts apps/web/src/views/__tests__/project-list-wiring.spec.ts apps/web/src/views/project-entry-wiring.spec.ts && git commit -m "feat(web): QA 停用提示 + 列表/详情接线 spec"
```

---

## 第 5 组：文档与端到端验证

### Task 5.1 文档：架构与用户指南

**Files:**
- Modify: `docs/kb-platform/architecture.md`（第 71 行迁移数、第 201 行 `projects` 行、第 220 行迁移清单段、第 203 行 `sync_events.kind` 枚举）
- Modify: `docs/kb-platform/user-guide.md`（§3.7「管理面（产品 / 项目 / 用户）」第 112 行起）

**Interfaces:**
- Consumes: 已落地的实现
- Produces: 文档与代码事实一致（迁移 13 个、`disabled_at` 列、`project-admin` kind、停用/恢复操作说明）

- [x] **Step 1: `architecture.md` §2.2 迁移数**（第 71 行）

`（12 个 migration）` → `（13 个 migration）`。

- [x] **Step 2: `architecture.md` §4 `projects` 行**（第 201 行）追加列说明

在该行字段列表末尾（`status / index_status / last_synced_rev` 之前）插入：

```
… llm_summary_enabled；**disabled_at（停用时刻，NULL=启用中；project-disable）**；status / index_status / last_synced_rev |
```

- [x] **Step 3: `architecture.md` §4 迁移清单段**（第 220–224 行）

`迁移 12 个文件（0000–0010＋0012，**无 0011**）` → `迁移 13 个文件（0000–0010＋0012＋0013，**无 0011**）`，并在链条末尾补：

```
`…0012-AiReviewBatch` → `…0013-ProjectDisable`（`projects` 加 `disabled_at` timestamptz，additive nullable）
```

- [x] **Step 4: `architecture.md` §4 `sync_events` 行**（第 203 行）补 kind

`kind ∈ svn/index/cred/watch/notify/review/ai/impact/qa/mcp` → 末尾补 `/project-admin`（并保留 `project_id NOT NULL` 与 detail 白名单的既有说明）。

- [x] **Step 5: `user-guide.md` §3.7 补停用/恢复操作**

在 §3.7 末尾追加一段（面向管理员，含「不再维护」语义与恢复语义）：

```markdown
**停用与恢复（仅管理员）**：详情页管理卡的「维护状态」段可停用不再维护的项目——停用后该项目**停止轮询与同步**（post-commit hook 唤醒同样被拦），三个手动触发（导入/同步/重建索引）返回 409；**数据与历史一律保留**，检索、浏览、历史与问答仍可用（问答会给出一条「该项目已停用…回答仅供参考」的提示）。恢复后**一个调度对账周期内**自动恢复轮询，停用期间积累的提交会作为**一批**处理（可能一次性产生较多通知与评审）。停用原因可选，只记录进该项目的**同步事件时间线**（项目详情「同步事件」卡）。
```

- [x] **Step 6: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add docs/kb-platform/architecture.md docs/kb-platform/user-guide.md && git commit -m "docs: 架构与用户指南补项目停用/恢复"
```

### Task 5.2 文档：手册、部署与速览

**Files:**
- Modify: `docs/kb-platform/software-manual.md`（§6.1「产品管理与项目接入（admin）」第 134 行起）
- Modify: `docs/kb-platform/deploy.md`（第 27–31 行「数据」段）
- Modify: `docs/kb-platform/server-deploy-runbook.md`（第 125–126、141、191 行附近）
- Modify: `CLAUDE.md`、`AGENTS.md`（各追加一节速览）

**Interfaces:**
- Consumes: Task 1.1 的迁移名与序号
- Produces: 升级须重跑 migrate 的显式声明（部署侧唯一可执行事实）

- [x] **Step 1: `software-manual.md` §6.1 补操作步骤**

在 §6.1 内追加（操作者视角，与用户指南同事实、不同粒度）：

```markdown
**停用/恢复项目**：项目详情 → 管理卡「维护状态」→「停用」（可填停用原因）。停用后：列表页该项目归入「已停用（N）」折叠组（默认收起），详情页顶部出现黄色横幅；轮询/同步/hook 唤醒停止；导入、同步、重建索引返回 409。恢复后一个对账周期（默认 10 秒）内自动恢复轮询。
```

- [x] **Step 2: `deploy.md`「数据」段改为本轮口径**

把「**ai-review-batching 带 1 个迁移…**」那一段整体替换为 project-disable 口径：迁移 `1760000000013-ProjectDisable`（`projects` 加 `disabled_at` timestamptz，additive nullable，不新建表），**load 新镜像后必须重跑 `pnpm migrate` 再 up**；漏跑的直接症状是 PATCH 停用报「column does not exist」。保留原段落中的通用说明（typeorm 命令形态见 runbook §4）。

- [x] **Step 3: `server-deploy-runbook.md` 三处迁移计数**

- 第 125 行「期望输出：12 行」→ **13 行**，并在括注里写「project-disable 新增 `1760000000013-ProjectDisable` 后的迁移数；2026-09-30 旧镜像只含 12 个」。
- 第 126 行「**本轮（ai-review-batching）迁移**」段 → 改为「**本轮（project-disable）迁移**：`1760000000013-ProjectDisable`」，并写明诚实升级要点（必须重跑迁移；漏跑症状=PATCH 停用报列不存在）。
- 第 141 行验收表第 1 行 → `select count(*) from migrations` **13**（旧镜像为 12）；表数仍 23（加列不建表）。
- 第 191 行「> **ai-review-batching（2026-09-30）升级要点**」→ 改为 project-disable 的升级要点段（**1 个迁移**、必须重跑、无新增环境变量、compose 白名单不变）。

- [x] **Step 4: `CLAUDE.md` 与 `AGENTS.md` 各追加一节速览**

```markdown
### 项目停用速览（project-disable 追加）

- **停用位** `projects.disabled_at TIMESTAMPTZ NULL`（迁移 `1760000000013-ProjectDisable`；additive nullable，存量行全 NULL=启用中；无索引、无回填；无新增 `KB_*` 变量）。**不重载 `PROJECT_STATUS`**（`projects.status` 归同步管道独占写）。
- **执行点（每处都可断言）**：① `watch-scheduler` 对账跳过停用行（`removeJobScheduler` 真正撤销，非「跑了再跳过」）；② `runProjectWatch` 入口闸门（定时轮询与 hook 唤醒的唯一汇合点；写 `watch/info{phase:'skip',skip:'disabled'}` + 返回空轮，**在 syncing 守卫之前**）；③ `POST …/import|sync|reindex` 前置 409（**闸门在 controller 不在 `enqueueSync`**——`history.service` 的读时回源也调它）；④ `TimeoutProcessor.run` 停用早退（**不改评审状态、不写审计**）。
- **收敛延迟**：一个 wake-scan tick（默认 10s），靠既有全量调度对账自愈，不依赖重启 worker、无 api→worker 新通道。
- **读侧只标注不拦截**：`ProjectViewDto.disabledAt` + MCP `ProjectMeta.disabledAt`；QA 只在既有 SSE `notice` 事件族加 `project-disabled`（文案不带日期）；检索/浏览/历史/MCP 命中响应**逐字不变**。
- **审计**：新 kind `'project-admin'`（13≤16 字符，`sync_events.kind` 无 CHECK 故免迁移），detail 白名单 `{action:'disable'|'restore', actor:{id,username,role}[, reason]}`；**停用原因不落列**（只进 detail）。
- **边界**：停用不打断在途一轮（跑完并回写下游）；停用期间提交不跳过——恢复后作为**一批**处理；手动「加入评审」不闸。
```

两份文件的上下文不同（`CLAUDE.md` 有「仓库定位/常用命令」段，`AGENTS.md` 是精简版），措辞按各自既有速览段的详略对齐；事实逐字一致。

- [x] **Step 5: 文档自查（无过期计数残留）**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && grep -rn "12 个 migration\|迁移 12 个文件\|12 行\|11 个\|迁移数.*12" docs/kb-platform/ | grep -v e2e-
```

Expected: 零命中（`e2e-*.md` 是历史测试记录，按当时事实写、一律不动）。

- [x] **Step 6: 提交**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git add docs/kb-platform/software-manual.md docs/kb-platform/deploy.md docs/kb-platform/server-deploy-runbook.md CLAUDE.md AGENTS.md && git commit -m "docs: 手册/部署/速览补项目停用与迁移计数 13"
```

### Task 5.3 全量验证

**Files:** 无（只跑命令）

**Interfaces:**
- Consumes: 第 1–4 组全部改动
- Produces: 一份全绿证据（单测 + 集成 + 构建），作为 Verify 阶段的前置

- [x] **Step 1: 单测**

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm test:unit`
Expected: 全绿。

- [x] **Step 2: 集成测试**

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && KB_IT=1 pnpm test:int`
Expected: 全绿（需要本地 pg/redis：先 `pnpm dev:pg` 且 `pnpm migrate`；集成用例自带 `KB_PG_DB=kb_test`）。

- [x] **Step 3: 构建**

Run: `cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm build && pnpm --filter @kb/web build`
Expected: 全绿（`vue-tsc` 会把 web 模板类型问题当场报出）。

- [x] **Step 4: 汇总证据并提交（若前几步有修补）**

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && git status --short
```

Expected: 除已提交内容外无残留未提交改动。把 Step 1–3 的输出摘要写进 Verify 阶段的证据文件（由 `/comet-verify` 生成，本任务不新建文档）。

### Task 5.4 端到端走查（人工，Verify 阶段执行）

**Files:** 无（真机走查）

**Interfaces:**
- Consumes: 已部署的新镜像（`load → migrate → up`）
- Produces: 一份可复核的走查记录（每条都要有可观察结果，不是「看着没问题」）

- [x] **Step 1: 起环境**

Run:

```bash
cd /home/wangwenrong/work/wangwrtest/codeGraphRga && pnpm dev:pg && pnpm migrate && pnpm dev:api & pnpm dev:worker & pnpm dev:web
```

Expected: api/worker/web 均起；`comet status` 之外无需额外工具。

- [x] **Step 2: 停用生效（一个 tick 内）**

以 admin 在详情页停用 4/6 号项目，观察：
- 一个 `KB_WATCH_WAKE_TICK_SEC`（默认 10s）后，该项目的 `watch:<id>` 调度从队列消失：`docker compose --env-file .env -f ops/docker-compose.yml exec -T redis redis-cli KEYS "bull:svn-watch:*"`，或看 worker 日志不再出现该项目的轮次。
- 列表页该项目归入「已停用（1）」折叠组（默认收起、按钮带数字）；详情页顶部黄色横幅出现。

- [x] **Step 3: hook 唤醒被拦**

向该项目的 hook 端点投递一次唤醒（`POST /hooks/<id>/<token>` 或直接 `redis-cli SET kb:hook:wake:<id> 1`）→ 观察一个 tick 后该项目的 `sync_events` 里出现 `watch/info{phase:'skip',skip:'disabled'}`，且**没有**新的 `svn` 轮次、`last_synced_rev` 不变。

- [x] **Step 4: 三个手动触发 409、状态仍可读**

```bash
curl -i -X POST -b "<adminCookie>" http://127.0.0.1:3100/admin/projects/4/{import,sync,reindex}
curl -i -b "<adminCookie>" "http://127.0.0.1:3100/admin/projects/4/events?limit=10"
```

Expected: 三触发皆 `409` 且体为 `项目已停用，无法触发同步；请先恢复`；`events` 仍 `200` 且能看到 `kind='project-admin'` 的停用审计行（含 `action`/`actor`/`reason`）。

- [x] **Step 5: 读侧零回归 + QA 标注**

- 检索/浏览/历史页对 4/6 均正常（响应内容与停用前逐字一致，历史页 `syncing=false` 不涨）；
- MCP `kb_projects` 返回里该项目 `disabledAt` 非 null；
- QA 页对 4/6 提问 → 流里出现一条 `notice`，前端提示条文案为「该项目已停用（不再维护），知识库内容可能滞后，回答仅供参考」，且 notice 出现在 meta 之前也能正常渲染。

- [x] **Step 6: 恢复即自动恢复轮询**

admin 点「恢复」→ 一个 tick 内该项目的 `watch:<id>` 调度重新出现；列表页回到 active 组；三个手动触发恢复 202 受理。若停用期间仓库有新提交，恢复后首轮把 `(last_synced_rev, HEAD]` 当**一个批次**处理（通知/评审一次性涌出——这是预期行为，不是缺陷）。

- [x] **Step 7: 记录走查结果**

把 Step 2–6 的观察（命令、时间点、输出摘要）写进 Verify 阶段的证据文件。**任一环节不达标就回到对应 Task**，不要在 Verify 阶段直接改实现（Native 纪律）——本 change 是 Classic，Verify 发现问题回到 Build 修改即可。

---

## 附：全局自查清单（提交前逐条确认）

- [x] `products/` 下没有任何手工修改（`git status --short products/` 为空）。
- [x] `ops/docker-compose.yml` 未被改动（`git diff --stat -- ops/` 为空）。
- [x] 审计 detail 里没有密码/证书字段（`grep -rn "project-admin" apps/api/src/projects/projects.service.ts` 只命中白名单三键）。
- [x] `AuditKind` 新成员长度 ≤16（`'project-admin'` = 13）。
- [x] 停用路径上没有任何写 `projects.status` / `index_status` / `last_synced_rev` 的语句。
- [x] `reconcileAll`/`reconcileProject` 用的 `IsNull()` 是 typeorm 的（不是裸 SQL），且 `wake-scan` 调度不受影响。
- [x] 停用闸门在 `runProjectWatch` 里位于 syncing 守卫**之前**。
- [x] `TimeoutProcessor.run` 的停用早退在 `TERMINAL` 之后、任何 notify/audit 之前，且不写 `reviews`。
- [x] `qa.service` 的 notice 在 `assertIndexReady` 之后、所有 return 之前。
- [x] 文档里的迁移计数一律为 **13**，`e2e-*.md` 未被触碰。
