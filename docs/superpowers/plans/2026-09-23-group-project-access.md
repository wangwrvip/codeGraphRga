---
change: group-project-access
design-doc: docs/superpowers/specs/2026-09-23-group-project-access-design.md
base-ref: 06a97974287951dafcd9ca924fde65b3f33040a7
archived-with: 2026-09-23-group-project-access
---

# 按项目的用户访问白名单（group-project-access）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 项目默认仅 admin 可见；user 被列入项目「可访问用户」名单（`project_user_access` 表）才可见、可访问；未授权访问与「项目不存在」同形 404；名单管理（整体替换 + 级联删订阅 + 审计）走 `GET/PUT /admin/projects/:id/access`，web 项目详情页提供管理段。

**Architecture:** 方案 A 守卫集中制——`ProjectAccessGuard` 挂在路径参数含项目 id 的 5 个用户侧控制器（类级）+ qa 的 ask()（方法级），列表端点（GET /projects、GET /reviews、GET /qa/sessions、GET /subscriptions）走 service 层过滤，body/非路径 projectId 面（POST /subscriptions、POST /qa/sessions、reviews/:id 全族、GET/DELETE /qa/sessions/:id）走显式断言；判定核心 `canAccess`/`visibleProjectIds`/`Viewer` 落在 `packages/kb-core`（api↔mcp 共用、无 Nest 依赖）；MCP 三工具经 `ToolContext.role` + `toViewer` 同源受限。

**Tech Stack:** NestJS 10（apps/api，全局 SessionsGuard→RolesGuard + 类/方法级 @UseGuards）、TypeORM 0.3 raw SQL + migration（packages/db）、Vue3 + Element Plus（apps/web）、MCP SDK 1.30 stateless HTTP（apps/mcp）、vitest（单测 `*.spec.ts` / 集成 `*.int.spec.ts`）。

**Spec:** `docs/superpowers/specs/2026-09-23-group-project-access-design.md`（权威技术方案，逐节承接）；`openspec/changes/group-project-access/tasks.md`（14 个任务编号对照）；`openspec/changes/group-project-access/design.md`（D1-D5）；`openspec/changes/group-project-access/specs/kb-project-access/spec.md`（delta spec 验收场景）。

## Global Constraints

以下硬约束逐字收录自 change 任务书，全任务隐含遵守：

1. **products/ 数据区只读；审计 detail 白名单只有 id/username（无密码/邮箱明文/凭据材料，绝不入库）**
2. **404 同形承诺：未授权与不存在均返回 `404 {message:'项目不存在'}`，与 apps/api/src/projects/projects.service.ts:149 逐字一致**
3. **admin 短路在判定函数内（不查库）；判定走查库不缓存**
4. **PUT /admin/projects/:id/access 全量替换语义；移除用户级联删其对该项目的 subscriptions（事务内）**
5. **migration 可回滚（DROP TABLE）；存量收紧零回填**
6. **既有 996 单测零回归；main 既有 11 例集成失败为已实证测试债不在本 change 清偿**

测试命令事实（全任务统一）：

- 单测（仓根执行）：`pnpm test:unit`
- 集成（必须从仓根执行、传 `apps/api/test/` 或 `apps/mcp/test/` 下完整相对路径，否则报 "No test files found"）：`KB_IT=1 pnpm exec vitest run apps/api/test/<文件名>.int.spec.ts --no-file-parallelism`
- 冒烟：`API_URL=http://127.0.0.1:3100 pnpm smoke`

补充约束（Design Doc §1/§4/§5/§9 已裁定，实现不得偏离）：

- 分组 = 既有 `users.role`（user/admin 两级），无组实体、不加列（D1）。
- 默认封闭：`project_user_access` 无行 = 该项目仅 admin 可见；存量收紧天然成立，migration 只建表零回填（D2/D5）。
- 部署顺序 migration → api → web；回滚 = 代码回滚即恢复全量可见（表保留无害）。
- 守卫依赖「路径参数名恒为 `id`」约定（6 个控制器已逐个实证一致）；`qa.controller.ts` 的 `GET/DELETE qa/sessions/:id` 也有 `:id` 参数（是**会话 id** 不是项目 id），故该控制器只能**方法级**挂守卫。
- TypeORM raw `query()` 对 UPDATE/DELETE 返回 `[rows, rowCount]` 二元组，禁止用返回计数判结果（本仓既有纪律）。
- 集成测试共享 `kb_test` 库且串行执行（`--no-file-parallelism`），夹具必须各 spec 自建自清。
- 每任务提交信息末尾加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 不动面（Design §2.3）：`admin/*` 全部端点（@Roles('admin') 恒全量）、`hooks`、`health`、worker 编排、`GET /notifications`（历史收件箱不清理，见 §5.2）、`DELETE /subscriptions/:id`（本人行语义，无泄露）。
- 已知边界记档（不实现）：被移除用户的评审指派残留（无法打开/流转 → 404，滞留至既有超时升级）；收件箱历史行不清理；worker 编排不改。

## 任务总览（与 tasks.md 编号对照）

| 计划任务 | 覆盖 tasks.md | 覆盖 Design Doc | 交付物 |
|---|---|---|---|
| Task 1 | 1.1 | §3.1 | migration `project_user_access` |
| Task 2 | 1.2 | §3.2 | kb-core 判定核心 + listProjectMetas viewer + AuditKind 扩展 |
| Task 3 | 3.1 | §4.2 | GET /projects 列表过滤 |
| Task 4 | 3.2（守卫半） | §4.1 | ProjectAccessGuard + 6 控制器挂载 |
| Task 5 | 3.2（断言/过滤半） | §2.2/§4.2 | reviews / qa-sessions / subscriptions 断言与过滤 |
| Task 6 | 2.1 + 2.2 | §5 | 名单管理 API（GET/PUT）+ 审计 + 级联删订阅 |
| Task 7 | 2.3 | §8 | 名单管理集成测试 |
| Task 8 | 3.3 | §2.4 | MCP 三工具拦截 |
| Task 9 | 3.4 | §8 | REST 拦截矩阵集成测试 |
| Task 10 | （5.2 前置） | §8 回归 | 既有 3 个集成 spec 夹具适配 |
| Task 11 | 4.1 + 4.2 | §6 | web api.ts + ProjectDetailView 白名单段 |
| Task 12 | （§4.3 顺手修复） | §4.3 | ProjectListView user 分组缺陷修复 |
| Task 13 | 5.2 | §8 | 全量回归 + 冒烟 |
| Task 14 | 5.3 + 5.1 | §7 | 文档 + 验收走查 |

文件写冲突审查：每个文件只在一个任务内被写（`packages/kb-core/src/index.ts` 仅 Task 2；`apps/api/src/qa/qa.controller.ts` 仅 Task 4；`apps/api/src/qa/qa-session.service.ts` 仅 Task 5；`apps/web/src/api.ts` 仅 Task 11；`apps/mcp/test/mcp-tools.int.spec.ts`、`mcp-smoke.int.spec.ts` 仅 Task 8 编译必改点；其余同理）。集成测试文件之间互不共享夹具。

---

### Task 1: migration——`project_user_access` 白名单表

**Files:**
- Create: `packages/db/src/migrations/1760000000009-ProjectUserAccess.ts`
- Modify: `packages/db/src/data-source.ts`（migrations 数组，当前 `:12-14`）

**Interfaces:**
- Consumes: 无（首个任务）。
- Produces: 表 `project_user_access(id BIGSERIAL PK, project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(project_id, user_id))` + 索引 `idx_project_user_access_user(user_id)`；迁移类名 `ProjectUserAccess1760000000009`（Task 2 起的全部 SQL 依赖此表）。

- [x] **Step 1: 创建迁移文件**

`packages/db/src/migrations/1760000000009-ProjectUserAccess.ts`（格式照抄 `1760000000001-ProjectsSlugComposite.ts` 先例）：

```typescript
import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * group-project-access：项目级用户访问白名单表（design §3.1）。
 * 一行 = 该用户可访问该项目；无行 = 仅 admin 可见（默认封闭 ⇒ 存量收紧天然成立，零回填）。
 * UNIQUE(project_id, user_id) 防重复；外键 CASCADE：项目/用户删除时名单行自动清理，无悬挂。
 * 回滚 DROP TABLE（代码回滚即恢复全量可见，表保留亦无害——design §7）。
 */
export class ProjectUserAccess1760000000009 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE project_user_access (
        id BIGSERIAL PRIMARY KEY,
        project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (project_id, user_id)
      )`);
    await q.query(`CREATE INDEX idx_project_user_access_user ON project_user_access(user_id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE project_user_access`);
  }
}
```

- [x] **Step 2: 注册到 migrations 数组**

`packages/db/src/data-source.ts`：在 `import { UserAdmin1760000000008 } ...` 之后追加一行 import，并把类名追加到 `migrations` 数组末尾：

```typescript
import { ProjectUserAccess1760000000009 } from './migrations/1760000000009-ProjectUserAccess';

export const migrations = [InitFoundation1760000000000, ProjectsSlugComposite1760000000001, CommitNotifyReview1760000000002, AiQaMcp1760000000003, SvnMtlsCred1760000000004, ReviewFiles1760000000005, CommitDiffs1760000000006, CommitDiffPath1760000000007, UserAdmin1760000000008, ProjectUserAccess1760000000009];
```

- [x] **Step 3: 执行迁移并验证**

Run: `pnpm migrate`（仓根；等价 `pnpm --filter @kb/db migration:run`，需要 dev PG 在跑，先 `pnpm dev:pg`）
Expected: 输出包含 `ProjectUserAccess1760000000009` 且 exit 0；重复执行报 "already executed" 类提示（幂等）。

- [x] **Step 4: 验证可回滚（硬约束 5）**

Run: `pnpm --filter @kb/db migration:revert && pnpm migrate`
Expected: revert 输出 `ProjectUserAccess1760000000009` reverted（DROP TABLE 成功）；随后再次 migrate 重建成功。

- [x] **Step 5: 提交**

```bash
git add packages/db/src/migrations/1760000000009-ProjectUserAccess.ts packages/db/src/data-source.ts
git commit -m "feat(db): project_user_access 白名单表迁移（默认封闭、可回滚）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: kb-core 判定核心（canAccess / visibleProjectIds / Viewer）+ listProjectMetas 可选 viewer + AuditKind 扩展

**Files:**
- Create: `packages/kb-core/src/project-access.ts`
- Create: `packages/kb-core/src/project-access.spec.ts`（单测）
- Modify: `packages/kb-core/src/projects-meta.ts:21-37`（`listProjectMetas` 加可选 viewer）
- Modify: `packages/kb-core/src/audit.ts:7-15`（AuditKind 联合追加 `'project-access'`）
- Modify: `packages/kb-core/src/index.ts`（导出）

**Interfaces:**
- Consumes: Task 1 的表 `project_user_access`；既有 `listProjectMetas(ds: DataSource): Promise<ProjectMeta[]>`。
- Produces（后续所有任务按此签名调用，不得改名）:
  - `interface Viewer { id: number; role: 'admin' | 'user' }`（api 的 `SessionUser`、MCP 经 `toViewer` 得到的对象结构上满足它）
  - `canAccess(ds: DataSource, viewer: Viewer, projectId: number): Promise<boolean>` —— admin 恒 true（短路在前、不查库）；user 查名单命中。判定走查库不缓存。
  - `visibleProjectIds(ds: DataSource, viewer: Viewer): Promise<number[] | null>` —— admin 返回 `null`（哨兵 = 全量，调用方免 JOIN/免过滤）；user 返回命中项目 id 升序数组（无命中 = 空数组）。
  - `listProjectMetas(ds: DataSource, viewer?: Viewer): Promise<ProjectMeta[]>` —— user 时 JOIN 白名单收窄；不传/admin 全量（既有调用方零破坏）。
  - `AuditKind` 追加 `'project-access'`（Task 6 审计用）。

- [x] **Step 1: 写失败单测**

`packages/kb-core/src/project-access.spec.ts`（fake DataSource 模式照抄 `packages/kb-core/src/pat.spec.ts` 的 `makeDs`：`query` 为 `vi.fn()`，按调用顺序 queue 返回值）：

```typescript
import { describe, expect, it, vi } from 'vitest';
import { canAccess, visibleProjectIds, type Viewer } from './project-access';
import { listProjectMetas } from './projects-meta';

/** fake DataSource：queue 里的对象按 query 调用顺序依次作为返回值 */
function makeDs(...queue: unknown[]) {
  const query = vi.fn();
  for (const item of queue) query.mockImplementationOnce(async () => item);
  return { query } as unknown as import('typeorm').DataSource;
}

const admin: Viewer = { id: 1, role: 'admin' };
const user: Viewer = { id: 7, role: 'user' };

describe('canAccess', () => {
  it('admin 短路：恒 true 且不查库（全局约束 3）', async () => {
    const ds = makeDs(); // queue 为空：任何 query 调用都会让断言暴露
    await expect(canAccess(ds, admin, 42)).resolves.toBe(true);
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('user 名单命中 → true（SQL 形状断言）', async () => {
    const ds = makeDs([{ ok: 1 }]);
    await expect(canAccess(ds, user, 42)).resolves.toBe(true);
    expect(ds.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM project_user_access'),
      [42, 7],
    );
  });

  it('user 名单未命中（空结果）→ false', async () => {
    const ds = makeDs([]);
    await expect(canAccess(ds, user, 42)).resolves.toBe(false);
  });
});

describe('visibleProjectIds', () => {
  it('admin → null 哨兵（不查库）', async () => {
    const ds = makeDs();
    await expect(visibleProjectIds(ds, admin)).resolves.toBeNull();
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('user → 命中项目 id 数组（pg BIGSERIAL/INT 经 Number 归一为 number）', async () => {
    const ds = makeDs([{ project_id: 3 }, { project_id: 9 }]);
    await expect(visibleProjectIds(ds, user)).resolves.toEqual([3, 9]);
  });

  it('user 无任何命中 → 空数组（不是 null）', async () => {
    const ds = makeDs([]);
    await expect(visibleProjectIds(ds, user)).resolves.toEqual([]);
  });
});

describe('listProjectMetas(ds, viewer?)', () => {
  it('user → SQL JOIN project_user_access 且带 user id 参数', async () => {
    const ds = makeDs([]);
    await listProjectMetas(ds, user);
    expect(vi.mocked(ds.query).mock.calls[0][0]).toContain('JOIN project_user_access');
    expect(vi.mocked(ds.query).mock.calls[0][1]).toEqual([7]);
  });

  it('不传 viewer / 传 admin → 既有全量 SQL（无 JOIN，零破坏）', async () => {
    const dsAdmin = makeDs([]);
    await listProjectMetas(dsAdmin, admin);
    expect(vi.mocked(dsAdmin.query).mock.calls[0][0]).not.toContain('project_user_access');
    const dsNone = makeDs([]);
    await listProjectMetas(dsNone);
    expect(vi.mocked(dsNone.query).mock.calls[0][0]).not.toContain('project_user_access');
  });
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm exec vitest run packages/kb-core/src/project-access.spec.ts`
Expected: FAIL——`Failed to resolve import "./project-access"`（模块不存在）。

- [x] **Step 3: 实现判定核心**

`packages/kb-core/src/project-access.ts`：

```typescript
import type { DataSource } from 'typeorm';

/**
 * 项目可见性判定核心（design §3.2，group-project-access）。
 * api（守卫/断言/列表过滤）与 mcp（三工具）共用；本包无 Nest 依赖。
 * api 的 SessionUser 与 MCP 经 PAT 鉴定的身份结构上均满足 Viewer。
 */
export interface Viewer {
  id: number;
  role: 'admin' | 'user';
}

/**
 * 项目对请求者可见 ⇔ admin 或名单命中。
 * admin 短路在前（不查库）；user 查 EXISTS。判定走查库、不缓存——名单变更即时生效。
 */
export async function canAccess(ds: DataSource, viewer: Viewer, projectId: number): Promise<boolean> {
  if (viewer.role === 'admin') return true;
  const rows = await ds.query(
    `SELECT 1 AS ok FROM project_user_access WHERE project_id=$1 AND user_id=$2 LIMIT 1`,
    [projectId, viewer.id],
  );
  return rows.length > 0;
}

/**
 * user 的可见项目 id 集（升序）。admin 返回 null 哨兵 = 全量（调用方免 JOIN/免过滤）。
 * user 无任何命中 → 空数组（调用方须直接给空结果，不再查库）。
 */
export async function visibleProjectIds(ds: DataSource, viewer: Viewer): Promise<number[] | null> {
  if (viewer.role === 'admin') return null;
  const rows = await ds.query(
    `SELECT project_id FROM project_user_access WHERE user_id=$1 ORDER BY project_id`,
    [viewer.id],
  );
  return (rows as Array<{ project_id: number | string }>).map((r) => Number(r.project_id));
}
```

`packages/kb-core/src/projects-meta.ts`——`listProjectMetas` 签名与实现改为（`ProjectMeta`/`resolveProject` 不动）：

```typescript
import type { DataSource } from 'typeorm';
import type { ProjectRow } from './project';
import type { Viewer } from './project-access';

/**
 * 全部项目的元信息清单（按产品/项目 slug 排序），用作可用项目提示与 kb_projects 返回体。
 * group-project-access：可选 viewer——user 时 JOIN 白名单只回其可访问项目；
 * 不传或 admin 时既有全量 SQL（既有调用方零破坏）。
 */
export async function listProjectMetas(ds: DataSource, viewer?: Viewer): Promise<ProjectMeta[]> {
  const rows = viewer && viewer.role === 'user'
    ? await ds.query(
      `SELECT pr.id AS product_id, pr.slug AS product_slug, p.id AS project_id, p.slug AS project_slug,
              p.name AS project_name, p.index_status, p.last_synced_rev
       FROM projects p JOIN products pr ON pr.id = p.product_id
       JOIN project_user_access pua ON pua.project_id = p.id AND pua.user_id = $1
       ORDER BY pr.slug, p.slug`,
      [viewer.id],
    )
    : await ds.query(
      `SELECT pr.id AS product_id, pr.slug AS product_slug, p.id AS project_id, p.slug AS project_slug,
              p.name AS project_name, p.index_status, p.last_synced_rev
       FROM projects p JOIN products pr ON pr.id = p.product_id
       ORDER BY pr.slug, p.slug`,
    );
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    productId: Number(r.product_id),
    productSlug: String(r.product_slug),
    projectId: Number(r.project_id),
    projectSlug: String(r.project_slug),
    projectName: String(r.project_name),
    indexStatus: String(r.index_status),
    lastSyncedRev: r.last_synced_rev === null ? null : Number(r.last_synced_rev),
  }));
}
```

`packages/kb-core/src/audit.ts`——AuditKind 联合在 `| 'user-admin';` 之前追加一段（保持既有注释结构）：

```typescript
  // 'project-access'：项目可访问用户名单变更（group-project-access）。
  // detail 白名单 {action, added:[{id,username}], removed:[{id,username}]}——无密码/邮箱/凭据材料。
  | 'project-access'
```

`packages/kb-core/src/index.ts`——追加导出（放在 `projects-meta` 导出之后即可）：

```typescript
export { canAccess, visibleProjectIds } from './project-access';
export type { Viewer } from './project-access';
```

- [x] **Step 4: 跑测试确认通过**

Run: `pnpm exec vitest run packages/kb-core/src/project-access.spec.ts`
Expected: PASS（8 个用例全绿）。

- [x] **Step 5: 全量单测零回归（硬约束 6）**

Run: `pnpm test:unit`
Expected: 全绿（基线 996 + 本任务新增 8）。

- [x] **Step 6: 提交**

```bash
git add packages/kb-core/src/project-access.ts packages/kb-core/src/project-access.spec.ts packages/kb-core/src/projects-meta.ts packages/kb-core/src/audit.ts packages/kb-core/src/index.ts
git commit -m "feat(kb-core): 项目可见性判定核心 canAccess/visibleProjectIds/Viewer + listProjectMetas 可选 viewer + AuditKind 扩展

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3: GET /projects 按请求者过滤

**Files:**
- Modify: `apps/api/src/projects/projects.service.ts:137-143`（`list()` 加可选 viewer）
- Modify: `apps/api/src/projects/projects.read.controller.ts`（`list()` 传 viewer；文件头补 import）
- Create: `apps/api/test/project-access-list.int.spec.ts`（集成）

**Interfaces:**
- Consumes: Task 2 的 `Viewer`（`@kb/kb-core`）；既有 `SessionUser`（`apps/api/src/auth/sessions.guard.ts:8-12`，结构上满足 Viewer）。
- Produces: `ProjectsService.list(viewer?: Viewer): Promise<ProjectViewDto[]>`——viewer 为 user 时只回名单命中项目（无命中 = 空数组）；不传（admin 控制器 `apps/api/src/projects/projects.controller.ts:10` 的 `this.projects.list()`）恒全量，**该调用处不改**。`GET /projects` user 响应收窄（web 全部项目下拉随之自动收窄，Design §4.3）。

- [x] **Step 1: 写失败集成测试**

`apps/api/test/project-access-list.int.spec.ts`（harness 照抄 `apps/api/test/users-admin.int.spec.ts`：`describe.skipIf(process.env.KB_IT !== '1')`、beforeAll 里 `KB_PG_DB=kb_test` + createDataSource + runMigrations + 建夹具 + NestFactory.create(AppModule) + session 中间件，afterAll 清理）：

```typescript
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { SESSION_TTL_MS } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 前缀 it-pal-：afterAll 按前缀清理（名单行随用户/项目级联删） */
d('GET /projects 按请求者过滤（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let user1Cookie: string; // 在名单
  let user2Cookie: string; // 不在名单
  let pidVisible: number;
  let pidHidden: number;

  const req = () => request(app.getHttpServer());
  const login = async (u: string, p: string): Promise<string> =>
    (await req().post('/auth/login').send({ username: u, password: p })).headers['set-cookie'][0].split(';')[0];

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const { loadPlatformConfig } = await import('@kb/shared');
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const bcryptMod = (await import('bcryptjs')).default;
    const hash = await bcryptMod.hash('pw-pal', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-pal-admin', $1, 'admin'), ('it-pal-u1', $1, 'user'), ('it-pal-u2', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash],
    );
    const ids = (await ds.query(
      `SELECT id, username FROM users WHERE username IN ('it-pal-admin','it-pal-u1','it-pal-u2')`,
    )) as Array<{ id: number; username: string }>;
    const idOf = (u: string) => Number(ids.find((r) => r.username === u)!.id);

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-pal-p', '列表过滤产品') ON CONFLICT DO NOTHING`);
    for (const slug of ['it-pal-vis', 'it-pal-hid']) {
      await ds.query(
        `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
         SELECT id, $2, '列表过滤项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-pal-p'
         ON CONFLICT DO NOTHING`,
        [slug],
      );
    }
    const projs = (await ds.query(
      `SELECT id, slug FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='it-pal-p' AND p.slug IN ('it-pal-vis','it-pal-hid')`,
    )) as Array<{ id: number; slug: string }>;
    pidVisible = Number(projs.find((r) => r.slug === 'it-pal-vis')!.id);
    pidHidden = Number(projs.find((r) => r.slug === 'it-pal-hid')!.id);
    // 只把 u1 加进 vis 项目的名单（u2、hid 项目零配置 → 默认封闭）
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [pidVisible, idOf('it-pal-u1')],
    );

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new (await import('@nestjs/common')).ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
      cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    adminCookie = await login('it-pal-admin', 'pw-pal');
    user1Cookie = await login('it-pal-u1', 'pw-pal');
    user2Cookie = await login('it-pal-u2', 'pw-pal');
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM users WHERE username IN ('it-pal-admin','it-pal-u1','it-pal-u2')`).catch(() => undefined);
    await ds?.query(
      `DELETE FROM projects p USING products pr WHERE p.product_id=pr.id AND pr.slug='it-pal-p'`,
    ).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-pal-p'`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  const slugs = (r: ReturnType<typeof request>) => (r.body as Array<{ slug: string }>).map((x) => x.slug);

  it('未配置名单/不在名单的 user：两个项目都不可见（空列表，delta spec「未配置名单的项目对 user 不可见」）', async () => {
    const r = await req().get('/projects').set('Cookie', user2Cookie);
    expect(r.status).toBe(200);
    expect(slugs(r)).toEqual([]);
  });

  it('名单成员：只见名单命中项目，不见未配置项目（delta spec「名单成员列表过滤」）', async () => {
    const r = await req().get('/projects').set('Cookie', user1Cookie);
    expect(r.status).toBe(200);
    expect(slugs(r)).toEqual(['it-pal-vis']);
  });

  it('admin 恒全量（delta spec「admin 不受限」）；/admin/projects 同样全量', async () => {
    const r = await req().get('/projects').set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(slugs(r)).toContain('it-pal-vis');
    expect(slugs(r)).toContain('it-pal-hid');
    const r2 = await req().get('/admin/projects').set('Cookie', adminCookie);
    expect(r2.status).toBe(200);
    expect(slugs(r2)).toContain('it-pal-hid');
  });

  it('未登录 → 401（全局 SessionsGuard 既有行为不回归）', async () => {
    expect((await req().get('/projects')).status).toBe(401);
  });
});
```

（夹具写法允许微调（如改参数顺序/循环样式），断言文案与期望结果不允许。）

- [x] **Step 2: 跑测试确认失败**

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/project-access-list.int.spec.ts --no-file-parallelism`
Expected: FAIL——user2 用例拿到两个项目（当前 `list()` 无过滤，`/projects` 全量返回）。

- [x] **Step 3: 实现 service 过滤 + 控制器传 viewer**

`apps/api/src/projects/projects.service.ts`——`list()` 改为（import 区补 `import type { Viewer } from '@kb/kb-core';`）：

```typescript
  /** group-project-access：viewer 为 user 时只回名单命中项目（design §4.2）；
   *  不传或 admin 恒全量（admin 控制器调用处不传）。 */
  async list(viewer?: Viewer): Promise<ProjectViewDto[]> {
    const rows = viewer && viewer.role === 'user'
      ? await this.ds.query(
        `SELECT p.*, pr.slug AS product_slug FROM projects p
         JOIN products pr ON pr.id = p.product_id
         JOIN project_user_access pua ON pua.project_id = p.id AND pua.user_id = $1
         ORDER BY p.id`,
        [viewer.id],
      )
      : await this.ds.query(
        `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id ORDER BY p.id`,
      );
    const cfg = loadPlatformConfig(process.cwd());
    return rows.map((r: Record<string, unknown>) => this.toViewRow(r, cfg.productsRoot));
  }
```

`apps/api/src/projects/projects.read.controller.ts` 改为：

```typescript
import { Controller, Get, Param, ParseIntPipe, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ProjectsService } from './projects.service';
import type { SessionUser } from '../auth/sessions.guard';

/** 登录用户只读（delta spec：用户侧接口对登录用户开放）；触发类操作在 /admin/* */
@Controller('projects')
export class ProjectsReadController {
  constructor(private readonly projects: ProjectsService) {}
  /** group-project-access：按请求者过滤（admin 全量；user 仅名单命中项目） */
  @Get() list(@Req() req: Request) { return this.projects.list(req.user as SessionUser); }
  @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.projects.get(id); }
}
```

（`apps/api/src/projects/projects.controller.ts` 的 `list()` 调用 `this.projects.list()` 不传 viewer——管理端恒全量，Design §4.2。）

- [x] **Step 4: 跑测试确认通过**

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/project-access-list.int.spec.ts --no-file-parallelism`
Expected: PASS（4 个用例全绿）。

- [x] **Step 5: 提交**

```bash
git add apps/api/src/projects/projects.service.ts apps/api/src/projects/projects.read.controller.ts apps/api/test/project-access-list.int.spec.ts
git commit -m "feat(api): GET /projects 按请求者过滤（user 仅名单命中项目）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: ProjectAccessGuard + 6 个用户侧控制器挂载

**Files:**
- Create: `apps/api/src/projects/access.guard.ts`
- Create: `apps/api/src/projects/access.guard.spec.ts`（单测）
- Modify: `apps/api/src/projects/projects.read.controller.ts`（类级 @UseGuards——本任务内改，与 Task 3 同文件先后无冲突：Task 3 已合入）
- Modify: `apps/api/src/history/history.controller.ts`（类级）
- Modify: `apps/api/src/search/search.controller.ts`（类级）
- Modify: `apps/api/src/browse/browse.controller.ts`（类级）
- Modify: `apps/api/src/impact/impact.controller.ts`（类级）
- Modify: `apps/api/src/qa/qa.controller.ts`（**仅 ask() 方法级**——qa/sessions/:id 的 :id 是会话 id，类级会把会话 id 当项目 id 判）

**Interfaces:**
- Consumes: Task 2 的 `canAccess`、`Viewer`；既有 `SessionUser`、`DATA_SOURCE`（`apps/api/src/bootstrap/data-source.provider.ts`）；全局守卫顺序 SessionsGuard→RolesGuard（`apps/api/src/app.module.ts` APP_GUARD 顺序）保证 `req.user` 先就位。
- Produces: `class ProjectAccessGuard implements CanActivate`（`apps/api/src/projects/access.guard.ts` 导出）。挂载后路径含项目 id 的用户侧路由全部受限；未授权/不存在同形 `404 {message:'项目不存在'}`（硬约束 2）。

守卫 DI 说明（写给实现者）：类级 `@UseGuards(ProjectAccessGuard)` 的守卫实例由**宿主模块**解析——projects/history/search/browse/impact/qa 六个模块都已 import `DbModule`（其 export `DATA_SOURCE`），无需改任何 module 文件。

- [x] **Step 1: 写失败单测**

`apps/api/src/projects/access.guard.spec.ts`（fake ExecutionContext，不拉 Nest 测试模块——守卫是纯逻辑 + 注入 ds）：

```typescript
import { describe, expect, it, vi } from 'vitest';
import { HttpException, HttpStatus } from '@nestjs/common';
import { ProjectAccessGuard } from './access.guard';

function makeCtx(params: Record<string, string> | undefined, user: unknown) {
  const req = { params, user };
  return { switchToHttp: () => ({ getRequest: () => req }) } as never;
}
/** queue 依次作为 ds.query 返回值；无剩余时 query 返回 [] */
function makeGuard(...queue: unknown[]) {
  const query = vi.fn();
  for (const item of queue) query.mockImplementationOnce(async () => item);
  const guard = new ProjectAccessGuard({ query } as never);
  return { guard, query };
}

const admin = { id: 1, username: 'a', role: 'admin' as const };
const user = { id: 7, username: 'u', role: 'user' as const };

describe('ProjectAccessGuard', () => {
  it('admin 直接放行且不查库（硬约束 3）', async () => {
    const { guard, query } = makeGuard();
    await expect(guard.canActivate(makeCtx({ id: '42' }, admin))).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it('req.user 缺失 → 401 未登录（防御性失败关闭）', async () => {
    const { guard } = makeGuard();
    await expect(guard.canActivate(makeCtx({ id: '42' }, undefined))).rejects.toMatchObject({
      status: HttpStatus.UNAUTHORIZED,
    });
  });

  it('无 :id 参数（列表路由）→ 直通不查库', async () => {
    const { guard, query } = makeGuard();
    await expect(guard.canActivate(makeCtx(undefined, user))).resolves.toBe(true);
    await expect(guard.canActivate(makeCtx({}, user))).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it('id 非正整数 → 404「项目不存在」（与 ProjectsService.get 同文案，先于 ParseIntPipe）', async () => {
    const { guard } = makeGuard();
    for (const bad of ['abc', '1.5', '-3', '0']) {
      await expect(guard.canActivate(makeCtx({ id: bad }, user))).rejects.toMatchObject({
        status: HttpStatus.NOT_FOUND,
        message: '项目不存在',
      });
    }
  });

  it('user 名单命中 → 放行（查库一次，参数 [42, 7]）', async () => {
    const { guard, query } = makeGuard([{ ok: 1 }]);
    await expect(guard.canActivate(makeCtx({ id: '42' }, user))).resolves.toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('project_user_access'), [42, 7]);
  });

  it('user 未命中 → 404 {message:"项目不存在"}（同形承诺，硬约束 2）', async () => {
    const { guard } = makeGuard([]);
    const err = await guard.canActivate(makeCtx({ id: '42' }, user)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect((err as HttpException).getMessage()).toBe('项目不存在');
  });
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm exec vitest run apps/api/src/projects/access.guard.spec.ts`
Expected: FAIL——`Cannot find module './access.guard'`。

- [x] **Step 3: 实现守卫**

`apps/api/src/projects/access.guard.ts`：

```typescript
import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { canAccess } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { SessionUser } from '../auth/sessions.guard';

/**
 * 项目访问守卫（design §4.1，方案 A 守卫集中制）：挂在路径参数含项目 id 的用户侧控制器。
 *
 * - 全局 SessionsGuard 先行（APP_GUARD 顺序），req.user 已就位——每请求恰好一次用户查询的总账不破；
 * - admin 直接放行（短路在判定函数内，不查库）；无 :id 参数（列表路由）直通，过滤在 service；
 * - id 非正整数 → 404（守卫先于 ParseIntPipe 运行，同形语义不受管道异常形状影响）；
 * - 未授权 → 404 {message:'项目不存在'}——与 ProjectsService.get（projects.service.ts:149）
 *   逐字一致，未授权与不存在同形（防枚举）。
 * 约定：路径参数名恒为 id（6 个控制器实证一致；新控制器若改参数名需显式断言，design §9）。
 */
@Injectable()
export class ProjectAccessGuard implements CanActivate {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const user = req.user as SessionUser | undefined;
    // 防御性失败关闭：SessionsGuard 必先运行并写 req.user；顺序被改坏时按未登录拒绝
    if (!user) throw new HttpException('未登录', HttpStatus.UNAUTHORIZED);
    if (user.role === 'admin') return true;
    const id = req.params?.id;
    if (id === undefined) return true; // 列表路由（无 :id）直通
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    if (!(await canAccess(this.ds, { id: user.id, role: user.role }, n))) {
      throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    }
    return true;
  }
}
```

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm exec vitest run apps/api/src/projects/access.guard.spec.ts`
Expected: PASS（6 个用例全绿）。

- [x] **Step 5: 挂载到 6 个控制器**

每个文件改法一致（import 区加两行，控制器类上加装饰器）：

```typescript
import { UseGuards } from '@nestjs/common';
import { ProjectAccessGuard } from '../projects/access.guard';
```

1. `apps/api/src/projects/projects.read.controller.ts`：
```typescript
@Controller('projects')
@UseGuards(ProjectAccessGuard)
export class ProjectsReadController { ... }
```
（`GET /projects` 无 `:id` → 守卫直通，过滤已在 Task 3；`GET /projects/:id` 受守卫拦截。）

2. `apps/api/src/history/history.controller.ts`：`@Controller('projects')` 上加 `@UseGuards(ProjectAccessGuard)`（覆盖 `:id/commits/:rev/diff`、`:id/compare`、POST `:id/commits/:rev/review`、GET `:id/commits` 四条路由）。

3. `apps/api/src/search/search.controller.ts`：同上（`:id/search`、`:id/symbols/:name/callers`、`:id/symbols/:name/callees`）。

4. `apps/api/src/browse/browse.controller.ts`：同上（`:id/tree`、`:id/file`）。

5. `apps/api/src/impact/impact.controller.ts`：同上（`:id/commits/:rev/impact`）。

6. `apps/api/src/qa/qa.controller.ts`——**只在 ask() 上方法级挂**（关键陷阱：`GET/DELETE qa/sessions/:id` 的 `:id` 是会话 id，类级挂守卫会把会话 id 当项目 id 误判）：
```typescript
  @Post('projects/:id/qa')
  @UseGuards(ProjectAccessGuard)
  async ask( ... ) { ... }
```
import 区同样加 `UseGuards` 与 `ProjectAccessGuard` 两行。其余 4 个方法（qa/sessions 族）**不挂**——它们的拦截在 Task 5。

- [x] **Step 6: 单测 + 相关集成回归**

Run: `pnpm test:unit`
Expected: 全绿。

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/project-access-list.int.spec.ts --no-file-parallelism`
Expected: PASS（Task 3 用例不回归；其用例未触达 :id 路由，守卫不改变其结果）。

（注：既有 sync-trigger / subscriptions / qa 三个集成 spec 此刻会红——user 直连项目级路由被守卫 404。这是预期中间态，Task 10 统一适配夹具；本任务不跑它们。）

- [x] **Step 7: 提交**

```bash
git add apps/api/src/projects/access.guard.ts apps/api/src/projects/access.guard.spec.ts apps/api/src/projects/projects.read.controller.ts apps/api/src/history/history.controller.ts apps/api/src/search/search.controller.ts apps/api/src/browse/browse.controller.ts apps/api/src/impact/impact.controller.ts apps/api/src/qa/qa.controller.ts
git commit -m "feat(api): ProjectAccessGuard 统一拦截项目级用户侧路由（未授权与不存在同形 404）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: reviews / qa-sessions / subscriptions 的断言与列表过滤（projectId 非路径参数的面）

**Files:**
- Modify: `apps/api/src/reviews/reviews.controller.ts`（:id 全族断言 + list 传 viewer）
- Modify: `apps/api/src/reviews/reviews.service.ts`（`list(input)` 加 viewer 过滤，当前 `:151-203`）
- Modify: `apps/api/src/qa/qa.controller.ts`（qa/sessions 四方法传 viewer——本任务内改，Task 4 已合入）
- Modify: `apps/api/src/qa/qa-session.service.ts`（`create`/`list`/`getWithMessages`/`remove` 加 viewer 断言/过滤）
- Modify: `apps/api/src/subscriptions/subscriptions.controller.ts`（list/add 传 viewer）
- Modify: `apps/api/src/subscriptions/subscriptions.service.ts`（`listMine`/`add` 加 viewer）

**Interfaces:**
- Consumes: Task 2 的 `canAccess`、`visibleProjectIds`、`Viewer`；Task 4 守卫已覆盖 `POST projects/:id/qa`（ask 不再改）。
- Produces:
  - `ReviewsService.list(input: { actorId: number; projectId?: number; status?: string; mine?: boolean; page?: number; pageSize?: number; viewer?: Viewer })`——user 时按可见集 `r.project_id = ANY($n)` 过滤；可见集空数组直接回空页。
  - `ReviewsController.assertReviewVisible(reviewId: number, user: SessionUser): Promise<void>`（private）——:id 全族入口第一道。
  - `QaSessionService.create(userId: number, projectId: number, viewer?: Viewer)` / `list(userId: number, projectId?: number, viewer?: Viewer)` / `getWithMessages(userId: number, sessionId: number, viewer?: Viewer)` / `remove(userId: number, sessionId: number, viewer?: Viewer)`。
  - `SubscriptionsService.listMine(userId: number, viewer?: Viewer)` / `add(userId: number, projectId: number, pathPattern?: string, viewer?: Viewer)`。
  - 断言失败一律 `404 {message:'项目不存在'}`（同形承诺）。

- [x] **Step 1: 写失败集成测试（先覆盖三个面）**

Create: `apps/api/test/project-access-body.int.spec.ts`（harness 与 Task 3 的 `project-access-list.int.spec.ts` 同款；夹具：产品 `it-pab-p`、项目 `it-pab-proj`（ready/ready、`file:///nonexistent`）、users `it-pab-admin`(admin)/`it-pab-u1`(user, 在名单)/`it-pab-u2`(user, 不在名单)；名单行只给 u1；另建一个评审行：`INSERT INTO reviews (project_id, revision, status, assignee_ids) VALUES ($pid, 1, 'pending', NULL)` 取回 reviewId；u1 建一条 qa 会话（直接 INSERT `qa_sessions (user_id, project_id, title)`）与一条订阅（直接 INSERT `subscriptions`））。用例与断言：

```typescript
  // GET /reviews：u2 不见该项目的评审（total 0 / items 不含）；u1 可见；admin 可见
  it('GET /reviews 按 viewer 过滤', async () => {
    const r2 = await req().get('/reviews').set('Cookie', user2Cookie);
    expect(r2.status).toBe(200);
    expect((r2.body as { total: number }).total).toBe(0);
    const r1 = await req().get('/reviews').set('Cookie', user1Cookie);
    expect((r1.body as { items: Array<{ id: number }> }).items.some((x) => x.id === reviewId)).toBe(true);
  });

  it('GET /reviews?projectId=<pid>：u2 显式点名不可见项目 → 仍 0 行（不是 404，列表是过滤语义）', async () => {
    const r = await req().get(`/reviews?projectId=${pid}`).set('Cookie', user2Cookie);
    expect(r.status).toBe(200);
    expect((r.body as { total: number }).total).toBe(0);
  });

  // reviews/:id 全族（detail/comments/diff/files/file-diff/transition/ai-review）
  it.each([
    ['get', `/reviews/${reviewId}`],
    ['get', `/reviews/${reviewId}/comments`],
    ['get', `/reviews/${reviewId}/diff`],
    ['get', `/reviews/${reviewId}/files`],
  ] as const)('reviews/:id 族 %s %s：u2 → 404 同形「项目不存在」；u1 → 不是该 404', async (method, path) => {
    const r2 = await req()[method](path).set('Cookie', user2Cookie);
    expect(r2.status).toBe(404);
    expect(r2.body).toEqual({ message: '项目不存在' });
    const r1 = await req()[method](path).set('Cookie', user1Cookie);
    expect(!(r1.status === 404 && r1.body?.message === '项目不存在')).toBe(true);
  });

  it('POST /reviews/:id/transition：u2 → 404 同形（且评审状态不变）', async () => {
    const r = await req().post(`/reviews/${reviewId}/transition`).set('Cookie', user2Cookie).send({ to: 'reviewing' });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ message: '项目不存在' });
    const row = await ds.query(`SELECT status FROM reviews WHERE id=$1`, [reviewId]);
    expect((row[0] as { status: string }).status).toBe('pending');
  });

  it('POST /reviews/:id/comments：u2 → 404 同形', async () => {
    const r = await req().post(`/reviews/${reviewId}/comments`).set('Cookie', user2Cookie).send({ body: 'x' });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ message: '项目不存在' });
  });

  // qa sessions
  it('GET /qa/sessions：u1 只见自己可见项目的会话；u2 空', async () => {
    const r1 = await req().get('/qa/sessions').set('Cookie', user1Cookie);
    expect(r1.status).toBe(200);
    expect((r1.body as Array<{ id: number }>).some((s) => s.id === u1SessionId)).toBe(true);
    const r2 = await req().get('/qa/sessions').set('Cookie', user2Cookie);
    expect(r2.body).toEqual([]);
  });

  it('GET /qa/sessions?projectId=<pid>：u2 → 空数组；POST /qa/sessions（u2 建会话）→ 404 同形', async () => {
    const r = await req().get(`/qa/sessions?projectId=${pid}`).set('Cookie', user2Cookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
    const r2 = await req().post('/qa/sessions').set('Cookie', user2Cookie).send({ projectId: pid });
    expect(r2.status).toBe(404);
    expect(r2.body).toEqual({ message: '项目不存在' });
  });

  it('GET/DELETE /qa/sessions/:id：u1（名单被移除的既有会话）→ 404 同形；u1 名单内 → 正常', async () => {
    // 用 u2 名单外加行的会话模拟「本人会话但项目不可见」：直接给 u2 插一条会话行
    const rGet = await req().get(`/qa/sessions/${u2SessionId}`).set('Cookie', u2Cookie);
    expect(rGet.status).toBe(404);
    expect(rGet.body).toEqual({ message: '项目不存在' });
    const rDel = await req().delete(`/qa/sessions/${u2SessionId}`).set('Cookie', u2Cookie);
    expect(rDel.status).toBe(404);
    expect(rDel.body).toEqual({ message: '项目不存在' });
    const rOk = await req().get(`/qa/sessions/${u1SessionId}`).set('Cookie', u1Cookie);
    expect(rOk.status).toBe(200);
  });

  // subscriptions
  it('POST /subscriptions（body projectId 不可见）→ 404 同形（不落库）', async () => {
    const r = await req().post('/subscriptions').set('Cookie', user2Cookie).send({ projectId: pid });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ message: '项目不存在' });
    const n = await ds.query(`SELECT count(*)::int AS n FROM subscriptions s JOIN users u ON u.id=s.user_id WHERE u.username='it-pab-u2'`);
    expect((n[0] as { n: number }).n).toBe(0);
  });

  it('GET /subscriptions：u2（不在名单）→ 空；u1 → 含自己的订阅', async () => {
    expect((await req().get('/subscriptions').set('Cookie', user2Cookie)).body).toEqual([]);
    const r1 = await req().get('/subscriptions').set('Cookie', user1Cookie);
    expect((r1.body as Array<{ projectId: number }>).some((s) => s.projectId === pid)).toBe(true);
  });

  it('不存在的项目 → 既有语义 404「项目不存在」（admin/user 一致，防枚举不回归）', async () => {
    const r = await req().post('/subscriptions').set('Cookie', user1Cookie).send({ projectId: 99999999 });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ message: '项目不存在' });
  });
```

（`u2SessionId` 夹具：beforeAll 里 `INSERT INTO qa_sessions (user_id, project_id, title) VALUES (<u2Id>, pid, 'x') RETURNING id`——u2 本人拥有但项目不可见的会话，验证本人会话之上的项目可见性断言。）

- [x] **Step 2: 跑测试确认失败**

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/project-access-body.int.spec.ts --no-file-parallelism`
Expected: FAIL——u2 的各面当前拿到 200/数据（无任何断言/过滤）。

- [x] **Step 3: 实现 reviews 面**

`apps/api/src/reviews/reviews.service.ts`——`list(input)` 的 input 类型追加 `viewer?: Viewer`（import `import { visibleProjectIds, type Viewer } from '@kb/kb-core';`），在 `const cond: string[] = [];` 之前插入：

```typescript
    // group-project-access：user 按可见项目集过滤（design §4.2）；可见集空 → 免查库直接空页
    let visible: number[] | null = null;
    if (input.viewer && input.viewer.role === 'user') {
      visible = await visibleProjectIds(this.ds, input.viewer);
      if (visible !== null && visible.length === 0) {
        return { total: 0, page, pageSize, items: [] };
      }
    }
```

在 `if (input.projectId !== undefined) { ... }` 分支**之后**追加：

```typescript
    if (visible !== null) {
      params.push(visible);
      cond.push(`r.project_id = ANY($${params.length}::int[])`);
    }
```

`apps/api/src/reviews/reviews.controller.ts`：
1. import 区加 `import { canAccess } from '@kb/kb-core';` 与 `import type { SessionUser } from '../auth/sessions.guard';`。
2. `list()` 的 `this.reviews.list({ actorId: ... })` 入参追加一行：`viewer: req.user as SessionUser,`。
3. 新增 private 断言方法（放在 `actorRoleOf` 旁）：

```typescript
  /** group-project-access：评审行 → 所属项目对请求者可见（404 同形，硬约束 2）。
   *  admin 直放；评审行不存在时不拦——「评审不存在」的 404 语义留给既有服务层。 */
  private async assertReviewVisible(reviewId: number, user: SessionUser): Promise<void> {
    if (user.role === 'admin') return;
    const rows = (await this.ds.query(`SELECT project_id FROM reviews WHERE id=$1`, [reviewId])) as Array<{ project_id: number }>;
    if (!rows[0]) return;
    if (!(await canAccess(this.ds, { id: user.id, role: user.role }, Number(rows[0].project_id)))) {
      throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    }
  }
```

4. 八个方法入口第一行调用断言（缺 `@Req()` 的方法补 `@Req() req: Request` 参数，import 已有 `Req`）：

```typescript
  @Get(':id')
  async detail(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<ReviewDetailView> {
    await this.assertReviewVisible(id, req.user as SessionUser);
    return this.comments.detail(id);
  }
```

同法改 `listComments`、`addComment`、`diff`、`files`、`fileDiff`、`transition`、`rerunAi`（每个方法体第一行 `await this.assertReviewVisible(id, req.user as SessionUser);`；`diff` 方法体是先 `const review = await this.comments.detail(id);`——断言插在它之前）。

- [x] **Step 4: 实现 qa-sessions 面**

`apps/api/src/qa/qa-session.service.ts`——import 区加：

```typescript
import { canAccess, visibleProjectIds, type Viewer } from '@kb/kb-core';
import { In } from 'typeorm';
```

（`In` 并入既有 typeorm import 行。）四个方法改为：

```typescript
  /** 创建会话；项目不存在**或对 viewer 不可见** → 404「项目不存在」（同形，防枚举） */
  async create(userId: number, projectId: number, viewer?: Viewer): Promise<{ id: number }> {
    try {
      await getProjectRowCore(this.ds, projectId);
    } catch (e) {
      if (e instanceof ProjectNotFoundError) throw new NotFoundException('项目不存在');
      throw e;
    }
    if (viewer && viewer.role === 'user' && !(await canAccess(this.ds, viewer, projectId))) {
      throw new NotFoundException('项目不存在');
    }
    const saved = await this.sessions.insert({ userId, projectId, title: '新会话' });
    return { id: saved.identifiers[0].id as number };
  }

  /** 本人会话列表（projectId 可选过滤），id 倒序；user 追加可见项目集过滤 */
  async list(userId: number, projectId: number | undefined, viewer?: Viewer): Promise<QaSessionSummary[]> {
    let visible: number[] | null = null;
    if (viewer && viewer.role === 'user') {
      visible = await visibleProjectIds(this.ds, viewer);
      if (visible !== null) {
        if (visible.length === 0) return [];
        if (projectId !== undefined && !visible.includes(projectId)) return [];
      }
    }
    const where = visible
      ? { userId, projectId: In(visible) }
      : projectId === undefined
        ? { userId }
        : { userId, projectId };
    const rows = await this.sessions.find({ where, order: { id: 'DESC' } });
    return rows.map(toSummary);
  }

  /** 本人会话 + 全量消息（id 升序）；非本人/不存在 → 404 不区分原因；本人会话但项目不可见 → 404「项目不存在」 */
  async getWithMessages(userId: number, sessionId: number, viewer?: Viewer): Promise<{ session: QaSessionSummary; messages: QaMessageView[] }> {
    const session = await this.sessions.findOne({ where: { id: sessionId, userId } });
    if (!session) throw new NotFoundException('会话不存在');
    if (viewer && viewer.role === 'user' && !(await canAccess(this.ds, viewer, session.projectId))) {
      throw new NotFoundException('项目不存在');
    }
    const rows = await this.messages.find({ where: { sessionId }, order: { id: 'ASC' } });
    return { session: toSummary(session), messages: rows.map(toMessageView) };
  }

  /** 删除会话：直接删行；qa_cache 不动（§5.7）。本人会话但项目不可见 → 404「项目不存在」 */
  async remove(userId: number, sessionId: number, viewer?: Viewer): Promise<void> {
    const session = await this.sessions.findOne({ where: { id: sessionId, userId } });
    if (!session) throw new NotFoundException('会话不存在');
    if (viewer && viewer.role === 'user' && !(await canAccess(this.ds, viewer, session.projectId))) {
      throw new NotFoundException('项目不存在');
    }
    await this.sessions.delete({ id: sessionId, userId });
  }
```

`apps/api/src/qa/qa.controller.ts`——`list`/`create`/`detail`/`remove` 四个方法把 `req.user as SessionUser` 传给 service（import 区加 `import type { SessionUser } from '../auth/sessions.guard';`；`ask()` 不动——Task 4 守卫已拦）：

```typescript
  @Get('qa/sessions')
  list(@Req() req: Request, @Query() query: ListSessionsQueryDto) {
    return this.sessionSvc.list(req.session.userId as number, query.projectId, req.user as SessionUser);
  }

  @Post('qa/sessions')
  create(@Req() req: Request, @Body() dto: CreateSessionDto) {
    return this.sessionSvc.create(req.session.userId as number, dto.projectId, req.user as SessionUser);
  }

  @Get('qa/sessions/:id')
  detail(@Req() req: Request, @Param('id', ParseIntPipe) sessionId: number) {
    return this.sessionSvc.getWithMessages(req.session.userId as number, sessionId, req.user as SessionUser);
  }

  @Delete('qa/sessions/:id')
  @HttpCode(204)
  async remove(@Req() req: Request, @Param('id', ParseIntPipe) sessionId: number): Promise<void> {
    await this.sessionSvc.remove(req.session.userId as number, sessionId, req.user as SessionUser);
  }
```

- [x] **Step 5: 实现 subscriptions 面**

`apps/api/src/subscriptions/subscriptions.service.ts`——import 区加 `import { canAccess, type Viewer } from '@kb/kb-core';`。

`listMine` 签名与 SQL 改为（user 时 JOIN 名单）：

```typescript
  async listMine(userId: number, viewer?: Viewer): Promise<SubscriptionView[]> {
    const rows = (await (viewer && viewer.role === 'user'
      ? this.ds.query(
        `SELECT s.id, s.project_id, s.path_pattern,
                p.slug AS project_slug, p.name AS project_name, pr.slug AS product_slug
         FROM subscriptions s
         JOIN projects p ON p.id = s.project_id
         JOIN products pr ON pr.id = p.product_id
         JOIN project_user_access pua ON pua.project_id = s.project_id AND pua.user_id = $2
        WHERE s.user_id=$1
        ORDER BY s.id`,
        [userId, viewer.id],
      )
      : this.ds.query(
        `SELECT s.id, s.project_id, s.path_pattern,
                p.slug AS project_slug, p.name AS project_name, pr.slug AS product_slug
         FROM subscriptions s
         JOIN projects p ON p.id = s.project_id
         JOIN products pr ON pr.id = p.product_id
        WHERE s.user_id=$1
        ORDER BY s.id`,
        [userId],
      ))) as Array<{ ... }>;  // 既有行类型不变
    ...  // 既有 map 不变
  }
```

`add` 签名加 `viewer?: Viewer`，在 `await this.assertProject(projectId);` 之后插入：

```typescript
    // group-project-access：项目不可见与不存在同形 404（硬约束 2）
    if (viewer && viewer.role === 'user' && !(await canAccess(this.ds, viewer, projectId))) {
      throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    }
```

`apps/api/src/subscriptions/subscriptions.controller.ts`——`list` 与 `add` 传 viewer（import 区加 `import type { SessionUser } from '../auth/sessions.guard';`）：

```typescript
  @Get()
  list(@Req() req: Request): Promise<SubscriptionView[]> {
    return this.subs.listMine(this.userId(req), req.user as SessionUser);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  add(@Req() req: Request, @Body() dto: AddSubscriptionDto): Promise<{ id: number }> {
    return this.subs.add(this.userId(req), dto?.projectId as number, dto?.pathPattern, req.user as SessionUser);
  }
```

（`DELETE /subscriptions/:id` 与 `GET /notifications` 不改——Design §2.2 不动面。）

- [x] **Step 6: 跑测试确认通过**

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/project-access-body.int.spec.ts --no-file-parallelism`
Expected: PASS（全部用例绿）。

Run: `pnpm test:unit`
Expected: 全绿。

- [x] **Step 7: 提交**

```bash
git add apps/api/src/reviews/reviews.controller.ts apps/api/src/reviews/reviews.service.ts apps/api/src/qa/qa.controller.ts apps/api/src/qa/qa-session.service.ts apps/api/src/subscriptions/subscriptions.controller.ts apps/api/src/subscriptions/subscriptions.service.ts apps/api/test/project-access-body.int.spec.ts
git commit -m "feat(api): reviews/qa-sessions/subscriptions 项目可见性断言与列表过滤（404 同形）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 名单管理 API（GET/PUT /admin/projects/:id/access）+ 审计 + 级联删订阅

**Files:**
- Create: `apps/api/src/projects/access.service.ts`
- Create: `apps/api/src/projects/access.service.spec.ts`（纯校验单测）
- Create: `apps/api/src/projects/access.controller.ts`
- Modify: `apps/api/src/projects/projects.module.ts`（注册 controller/provider）

**Interfaces:**
- Consumes: Task 1 表、Task 2 `writeAudit` + `AuditKind 'project-access'`；挂载先例 `apps/api/src/notifications/review-routes.controller.ts`（@Controller('admin/projects') + @Roles('admin')）与 `review-routes.service.ts`（整体替换事务 + requireProject/requireUsers 先例）。
- Produces（Task 7 集测与 Task 11 web 按此契约）:
  - `GET /admin/projects/:id/access` → `200 { users: Array<{ userId: number; username: string; addedAt: string }> }`（JOIN users 回显用户名，ORDER BY user_id；addedAt 为 ISO 字符串）。项目不存在 → `404 {message:'项目不存在'}`。
  - `PUT /admin/projects/:id/access`，body `{ userIds?: unknown }`，**全量替换**（硬约束 4）→ 响应同 GET 形状。校验序：项目不存在 404；`userIds` 非数组 → 400「userIds 必须是数组」；含非正整数 → 400「userIds 必须是正整数数组」；含重复 → 400「userIds 含重复 id」；任一 userId 不存在 → 404「用户不存在：<逗号分隔缺失 id>」。**停用用户允许**（停用可逆，启用即恢复）；**admin 用户允许**（冗余行无害，判定短路在前）。
  - 事务体：读旧名单 → 精确 diff（added/removed）→ 删 removed 行 + 插 added 行 → **级联删 removed 用户对本项目的 subscriptions**（硬约束 4）→ `writeAudit(mgr, projectId, 'project-access', 'ok', { action: 'set', added: [{id, username}], removed: [{id, username}] })`（硬约束 1：detail 白名单只有 id/username）。
  - 导出纯函数 `parseUserIds(raw: unknown): number[]`（供单测直打 400 面）。

- [x] **Step 1: 写失败单测（纯校验）**

`apps/api/src/projects/access.service.spec.ts`：

```typescript
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { parseUserIds } from './access.service';

describe('parseUserIds（PUT 校验面）', () => {
  it('非数组 → 400「userIds 必须是数组」', () => {
    for (const bad of [undefined, null, '1,2', 42, {}]) {
      expect(() => parseUserIds(bad)).toThrow(BadRequestException);
      try { parseUserIds(bad); } catch (e) { expect((e as BadRequestException).getMessage()).toBe('userIds 必须是数组'); }
    }
  });

  it('含非正整数（含字符串数字/小数/0/负数）→ 400「userIds 必须是正整数数组」', () => {
    for (const bad of [[1, '2'], [1.5], [0], [-3], [1, null]]) {
      try { parseUserIds(bad); throw new Error('应抛 400'); }
      catch (e) {
        if (!(e instanceof BadRequestException)) throw e;
        expect(e.getMessage()).toBe('userIds 必须是正整数数组');
      }
    }
  });

  it('重复 id → 400「userIds 含重复 id」', () => {
    try { parseUserIds([5, 5]); throw new Error('应抛 400'); }
    catch (e) {
      if (!(e instanceof BadRequestException)) throw e;
      expect(e.getMessage()).toBe('userIds 含重复 id');
    }
  });

  it('合法：空数组（= 清空名单）与正常数组原样返回副本', () => {
    expect(parseUserIds([])).toEqual([]);
    expect(parseUserIds([3, 1])).toEqual([3, 1]);
  });
});
```

- [x] **Step 2: 跑测试确认失败**

Run: `pnpm exec vitest run apps/api/src/projects/access.service.spec.ts`
Expected: FAIL——`Cannot find module './access.service'`。

- [x] **Step 3: 实现 service + controller + 模块注册**

`apps/api/src/projects/access.service.ts`：

```typescript
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { writeAudit } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

/** 名单一行（GET/PUT 共用出口形状）：只有 id/用户名/加入时间，无任何敏感字段 */
export interface AccessUserItem {
  userId: number;
  username: string;
  addedAt: string;
}
export interface AccessView {
  users: AccessUserItem[];
}

/**
 * PUT body 的 userIds 纯校验（design §5.1）：400 三面（非数组/非正整数数组/含重复）。
 * 导出为纯函数供单测直打；空数组合法 = 清空名单（收紧为仅 admin）。
 */
export function parseUserIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) throw new BadRequestException('userIds 必须是数组');
  if (raw.some((v) => !Number.isInteger(v) || (v as number) <= 0)) {
    throw new BadRequestException('userIds 必须是正整数数组');
  }
  const ids = raw as number[];
  if (new Set(ids).size !== ids.length) throw new BadRequestException('userIds 含重复 id');
  return [...ids];
}

/**
 * 项目可访问用户名单的读写面（design §5.1，整体替换语义同 review-routes 先例）。
 * 校验全在写入前收口、错误全中文；停用用户允许（停用可逆，启用即恢复，名单不联动清理）；
 * admin 用户允许（冗余行无害——判定 admin 短路在前）。
 */
@Injectable()
export class AccessService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async list(projectId: number): Promise<AccessView> {
    await this.requireProject(projectId);
    return this.selectUsers(this.ds, projectId);
  }

  /** 整体替换：先全校验，再在一个事务里 精确增删 + 级联删订阅 + 审计（design §5.1/§5.2/§5.3） */
  async replace(projectId: number, rawUserIds: unknown): Promise<AccessView> {
    await this.requireProject(projectId);
    const userIds = parseUserIds(rawUserIds);
    await this.requireUsers(userIds);

    return this.ds.transaction(async (mgr) => {
      // 旧名单（含用户名，审计 diff 直接可用）
      const oldRows = (await mgr.query(
        `SELECT pua.user_id, u.username FROM project_user_access pua
         JOIN users u ON u.id = pua.user_id
         WHERE pua.project_id=$1 ORDER BY pua.user_id`,
        [projectId],
      )) as Array<{ user_id: number; username: string }>;
      const oldIds = oldRows.map((r) => r.user_id);
      const removed = oldRows.filter((r) => !userIds.includes(r.user_id));
      const removedIds = removed.map((r) => r.user_id);
      const addedIds = userIds.filter((id) => !oldIds.includes(id));

      // 精确增删（保留未变成员的 added_at；UNIQUE 兜底并发）
      if (removedIds.length > 0) {
        await mgr.query(`DELETE FROM project_user_access WHERE project_id=$1 AND user_id = ANY($2)`, [projectId, removedIds]);
      }
      if (addedIds.length > 0) {
        await mgr.query(
          `INSERT INTO project_user_access (project_id, user_id) SELECT $1, x FROM unnest($2::int[]) AS x
           ON CONFLICT DO NOTHING`,
          [projectId, addedIds],
        );
      }
      // 级联（design §5.2）：移除用户的既有订阅会让 worker 推送隐藏项目动态——事务内一并清除
      if (removedIds.length > 0) {
        await mgr.query(`DELETE FROM subscriptions WHERE project_id=$1 AND user_id = ANY($2)`, [projectId, removedIds]);
      }

      // 审计（硬约束 1：detail 白名单只有 id/username）
      const addedNames = await this.namesOf(mgr as unknown as DataSource, addedIds);
      await writeAudit(mgr, projectId, 'project-access', 'ok', {
        action: 'set',
        added: addedIds.map((id) => ({ id, username: addedNames.get(id) ?? '' })),
        removed: removed.map((r) => ({ id: r.user_id, username: r.username })),
      });
      return this.selectUsers(mgr as unknown as DataSource, projectId);
    });
  }

  /** 当前名单（JOIN users 回显用户名；mgr|ds 双形态：事务内与独立查询各用各的） */
  private async selectUsers(conn: DataSource, projectId: number): Promise<AccessView> {
    const rows = (await conn.query(
      `SELECT pua.user_id, u.username, pua.created_at FROM project_user_access pua
       JOIN users u ON u.id = pua.user_id
       WHERE pua.project_id=$1 ORDER BY pua.user_id`,
      [projectId],
    )) as Array<{ user_id: number; username: string; created_at: Date | string }>;
    return {
      users: rows.map((r) => ({
        userId: Number(r.user_id),
        username: r.username,
        addedAt: new Date(r.created_at).toISOString(),
      })),
    };
  }

  /** 项目不存在 → 404（与 review-routes 同文案） */
  private async requireProject(projectId: number): Promise<void> {
    const rows = (await this.ds.query(`SELECT id FROM projects WHERE id=$1`, [projectId])) as Array<{ id: number }>;
    if (!rows[0]) throw new NotFoundException('项目不存在');
  }

  /** userId 必须真实存在 → 404 且指明缺失 id（design §5.1；停用/admin 用户放行） */
  private async requireUsers(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    const rows = (await this.ds.query(`SELECT id FROM users WHERE id = ANY($1)`, [ids])) as Array<{ id: number }>;
    const found = new Set(rows.map((r) => Number(r.id)));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length > 0) throw new NotFoundException(`用户不存在：${missing.join(', ')}`);
  }

  /** id → username（审计 detail 用；查不到给空串——存在性已由 requireUsers 保证，此处只兜底） */
  private async namesOf(conn: DataSource, ids: number[]): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    const rows = (await conn.query(`SELECT id, username FROM users WHERE id = ANY($1)`, [ids])) as Array<{ id: number; username: string }>;
    return new Map(rows.map((r) => [Number(r.id), r.username]));
  }
}
```

注意：`selectUsers(mgr as unknown as DataSource, projectId)` 的 `as unknown as DataSource` 是刻意的——TypeORM `EntityManager` 与 `DataSource` 的 `query` 签名兼容，事务内必须用 mgr 才与业务写原子。同理 `namesOf(mgr as unknown as DataSource, ...)`。

`apps/api/src/projects/access.controller.ts`：

```typescript
import { Body, Controller, Get, Param, ParseIntPipe, Put } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { AccessService, type AccessView } from './access.service';

/** PUT body：整体替换的名单（校验在服务层，错误一律中文） */
interface PutAccessDto {
  userIds?: unknown;
}

/**
 * 项目可访问用户名单管理（design §5.1）。挂 admin/projects + 全类 @Roles('admin')
 * （review-routes 同款挂法；未登录 401 由全局 SessionsGuard 兜）。
 * PUT 是整体替换：body.userIds 就是该项目替换后的全部名单（空数组 = 清空 → 收紧为仅 admin）。
 */
@Controller('admin/projects')
@Roles('admin')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Get(':id/access')
  list(@Param('id', ParseIntPipe) id: number): Promise<AccessView> {
    return this.access.list(id);
  }

  @Put(':id/access')
  replace(@Param('id', ParseIntPipe) id: number, @Body() dto: PutAccessDto): Promise<AccessView> {
    return this.access.replace(id, dto?.userIds);
  }
}
```

`apps/api/src/projects/projects.module.ts` 改为：

```typescript
import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { AccessController } from './access.controller';
import { AccessService } from './access.service';
import { ProjectsController } from './projects.controller';
import { ProjectsReadController } from './projects.read.controller';
import { ProjectsService } from './projects.service';

@Module({
  imports: [DbModule],
  controllers: [ProjectsController, ProjectsReadController, AccessController],
  providers: [ProjectsService, AccessService],
})
export class ProjectsModule {}
```

- [x] **Step 4: 跑单测确认通过**

Run: `pnpm exec vitest run apps/api/src/projects/access.service.spec.ts`
Expected: PASS（4 个用例绿）。

Run: `pnpm test:unit`
Expected: 全绿。

- [x] **Step 5: 提交**

```bash
git add apps/api/src/projects/access.service.ts apps/api/src/projects/access.service.spec.ts apps/api/src/projects/access.controller.ts apps/api/src/projects/projects.module.ts
git commit -m "feat(api): 项目可访问用户名单管理 API（整体替换 + 级联删订阅 + kind=project-access 审计）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7: 名单管理集成测试（读写 + 403 + 即时生效 + 级联 + 审计 + 边界）

**Files:**
- Create: `apps/api/test/project-access-admin.int.spec.ts`

**Interfaces:**
- Consumes: Task 6 的 GET/PUT 端点与错误面；Task 3/4/5 的可见性行为（验证「名单变更即时生效」）。
- Produces: 覆盖 delta spec「项目可访问用户名单管理」全部场景（整体替换一次性生效 / 添加用户即时生效 / 移除用户即时失效 + 订阅一并清除 / 停用用户保留名单 / 非管理员调用 403 无副作用）。

夹具设计（beforeAll，harness 同 Task 3）：产品 `it-paa-p`、项目 `it-paa-proj`（ready/ready）；users `it-paa-admin`(admin)、`it-paa-a`/`it-paa-b`/`it-paa-c`(user)。cookies：admin/a/b。beforeAll 末尾**不做任何名单配置**（首用例从未配置态开始）。

- [x] **Step 1: 写集成测试**

`apps/api/test/project-access-admin.int.spec.ts` 用例全集（每个用例的断言策略写死）：

```typescript
  it('未配置名单：GET → 空 users；user 不可见项目（默认封闭基线）', async () => {
    const r = await req().get(`/admin/projects/${pid}/access`).set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ users: [] });
    const list = await req().get('/projects').set('Cookie', userACookie);
    expect((list.body as Array<{ slug: string }>).map((x) => x.slug)).not.toContain('it-paa-proj');
  });

  it('非管理员调用 → 403 且不产生任何副作用（delta spec「非管理员调用」）', async () => {
    const g = await req().get(`/admin/projects/${pid}/access`).set('Cookie', userACookie);
    expect(g.status).toBe(403);
    const p = await req().put(`/admin/projects/${pid}/access`).set('Cookie', userACookie).send({ userIds: [aId] });
    expect(p.status).toBe(403);
    const n = await ds.query(`SELECT count(*)::int AS n FROM project_user_access WHERE project_id=$1`, [pid]);
    expect((n[0] as { n: number }).n).toBe(0);
  });

  it('PUT {A,C} → GET 回 {A,C}；整体替换为 {A,B} → C 移除 B 新增一次性生效（delta spec「整体替换一次性生效」）', async () => {
    const r1 = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [aId, cId] });
    expect(r1.status).toBe(200);
    expect((r1.body.users as Array<{ userId: number }>).map((u) => u.userId).sort()).toEqual([aId, cId].sort());
    expect((r1.body.users as Array<{ username: string; addedAt: string }>).every((u) => typeof u.addedAt === 'string' && u.addedAt)).toBe(true);

    const r2 = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [aId, bId] });
    expect(r2.status).toBe(200);
    const ids = (r2.body.users as Array<{ userId: number }>).map((u) => u.userId);
    expect(ids).toContain(aId);
    expect(ids).toContain(bId);
    expect(ids).not.toContain(cId);
  });

  it('添加用户即时生效：B 加入后立即可见项目并可直连详情（delta spec「添加用户即时生效」）', async () => {
    // 承上用例 B 已在名单
    const list = await req().get('/projects').set('Cookie', userBCookie);
    expect((list.body as Array<{ slug: string }>).map((x) => x.slug)).toContain('it-paa-proj');
    const detail = await req().get(`/projects/${pid}`).set('Cookie', userBCookie);
    expect(detail.status).toBe(200);
    expect(detail.body.slug).toBe('it-paa-proj');
  });

  it('移除用户即时失效 + 订阅一并清除（delta spec「移除用户即时失效」）', async () => {
    // 前置：给 B 建一条本项目订阅 + 确认 B 可见
    await ds.query(`INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1, $2, '')`, [bId, pid]);
    expect(((await req().get('/projects').set('Cookie', userBCookie)).body as Array<{ slug: string }>).some((x) => x.slug === 'it-paa-proj')).toBe(true);

    const r = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [aId] });
    expect(r.status).toBe(200);
    // 可见性立即失去
    expect(((await req().get('/projects').set('Cookie', userBCookie)).body as Array<{ slug: string }>).some((x) => x.slug === 'it-paa-proj')).toBe(false);
    // 直连项目级接口 404 同形
    const detail = await req().get(`/projects/${pid}`).set('Cookie', userBCookie);
    expect(detail.status).toBe(404);
    expect(detail.body).toEqual({ message: '项目不存在' });
    // 订阅行已被级联删除
    const n = await ds.query(`SELECT count(*)::int AS n FROM subscriptions WHERE user_id=$1 AND project_id=$2`, [bId, pid]);
    expect((n[0] as { n: number }).n).toBe(0);
  });

  it('审计行：kind=project-access、detail 白名单只有 id/username（硬约束 1）', async () => {
    const rows = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='project-access' ORDER BY id`,
      [pid],
    ) as Array<{ detail: Record<string, unknown> }>;
    expect(rows.length).toBeGreaterThanOrEqual(3); // {A,C} / {A,B} / {A} 三次 PUT
    const last = rows[rows.length - 1].detail;
    expect(last.action).toBe('set');
    expect(JSON.stringify(last.added)).toBe('[]'); // 最后一次只移除 B
    expect(JSON.stringify(last.removed)).toBe(JSON.stringify([{ id: bId, username: 'it-paa-b' }]));
    // 白名单纪律：整个 detail 序列化后不出现敏感键
    const s = JSON.stringify(rows.flatMap((r) => r.detail));
    for (const key of ['password', 'email', 'hash', 'cred', 'token']) expect(s).not.toContain(key);
  });

  it('停用用户保留名单：停用 → 启用后无需重新添加即恢复访问（delta spec「停用用户保留名单」）', async () => {
    // 名单当前为 {A}
    await ds.query(`UPDATE users SET disabled=true WHERE id=$1`, [aId]);
    await ds.query(`UPDATE users SET disabled=false WHERE id=$1`, [aId]);
    // 重新登录拿新会话（停用期间会话失效）
    const freshCookie = await login('it-paa-a', 'pw-paa');
    const list = await req().get('/projects').set('Cookie', freshCookie);
    expect((list.body as Array<{ slug: string }>).map((x) => x.slug)).toContain('it-paa-proj');
    const g = await req().get(`/admin/projects/${pid}/access`).set('Cookie', adminCookie);
    expect((g.body.users as Array<{ userId: number }>).map((u) => u.userId)).toEqual([aId]); // 名单行未被动过
  });

  it('admin 用户可入名单（冗余行无害）；停用用户可入名单', async () => {
    const r = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [adminId] });
    expect(r.status).toBe(200);
    expect((r.body.users as Array<{ userId: number }>).map((u) => u.userId)).toEqual([adminId]);
  });

  it('校验面：userIds 非数组/含非整数/含重复 → 400 中文；任一 userId 不存在 → 404 指明缺失 id', async () => {
    const put = async (body: unknown) =>
      (await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send(body as object));
    expect((await put({ userIds: 'x' })).status).toBe(400);
    expect((await put({ userIds: [1.5] })).status).toBe(400);
    expect((await put({ userIds: [aId, aId] })).status).toBe(400);
    expect((await put({})).status).toBe(400); // userIds 缺失 = undefined → 非数组
    const miss = await put({ userIds: [aId, 99999999] });
    expect(miss.status).toBe(404);
    expect(miss.body.message).toBe('用户不存在：99999999');
  });

  it('项目不存在 → GET/PUT 均 404「项目不存在」', async () => {
    const g = await req().get('/admin/projects/99999999/access').set('Cookie', adminCookie);
    expect(g.status).toBe(404);
    expect(g.body).toEqual({ message: '项目不存在' });
    const p = await req().put('/admin/projects/99999999/access').set('Cookie', adminCookie).send({ userIds: [] });
    expect(p.status).toBe(404);
    expect(p.body).toEqual({ message: '项目不存在' });
  });

  it('PUT 空数组 → 清空名单（收紧为仅 admin）', async () => {
    const r = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ users: [] });
    const n = await ds.query(`SELECT count(*)::int AS n FROM project_user_access WHERE project_id=$1`, [pid]);
    expect((n[0] as { n: number }).n).toBe(0);
  });
```

afterAll 清理：删 users（`it-paa-%` 前缀）、项目、产品；`DELETE FROM sync_events WHERE project_id = <pid> AND kind='project-access'`（项目删除会级联，但显式删保险）。

- [x] **Step 2: 跑测试（Task 7）**

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/project-access-admin.int.spec.ts --no-file-parallelism`
Expected: PASS（11 个用例全绿——Task 6 实现已合入；若有红，属 Task 6 回归，回 Task 6 修实现而非改断言，断言已对齐 delta spec 场景）。

- [x] **Step 3: 提交**

```bash
git add apps/api/test/project-access-admin.int.spec.ts
git commit -m "test(api): 项目名单管理集成测试（整体替换/即时生效/级联删订阅/审计白名单/停用保留/403/校验面）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: MCP 面拦截（kb_projects 过滤 + kb_explore/kb_svn_history 访问断言）

**Files:**
- Modify: `apps/mcp/src/tools/types.ts`（ToolContext 加 role；projectNotFoundOutput 加可选 viewer；新增 toViewer）
- Modify: `apps/mcp/src/tools/kb-explore.ts`（canAccess 断言）
- Modify: `apps/mcp/src/tools/kb-svn-history.ts`（canAccess 断言）
- Modify: `apps/mcp/src/tools/kb-projects.ts`（过滤版清单）
- Modify: `apps/mcp/src/tools/register.ts`（kbProjects 传 ctx）
- Modify: `apps/mcp/src/main.ts`（ctx 注入 role）
- Modify: `apps/mcp/test/mcp-tools.int.spec.ts:170`（编译必改：registerTools ctx 补 role）
- Modify: `apps/mcp/test/mcp-smoke.int.spec.ts:139`（同上）
- Create: `apps/mcp/test/mcp-project-access.int.spec.ts`（集成）

**Interfaces:**
- Consumes: Task 2 的 `canAccess`、`Viewer`、`listProjectMetas(ds, viewer?)`；既有 `PatIdentity { patId, userId, username, role: string }`（`packages/kb-core/src/pat.ts:24`）——`verifyPat` 已带 role，只需透传。
- Produces:
  - `ToolContext { userId: number; role: string }`（role 必填——迫使全部调用点显式表态）。
  - `toViewer(ctx: ToolContext): Viewer`（`ctx.role === 'admin' ? 'admin' : 'user'`）。
  - `projectNotFoundOutput(deps: ToolDeps, ref: string | number, viewer?: Viewer): Promise<ToolOutput>`——viewer 为 user 时可用清单只含其可访问项目（否则拒绝信息本身泄露全量项目清单）。
  - kb_explore / kb_svn_history：resolveProject 命中后加 `canAccess` 断言，未授权返回与「项目不存在」**同文本**的 isError 输出（`项目不存在（引用：<ref>）…`，不泄露项目真实存在性）。
  - kb_projects：user 只回可见项目（total 同步收窄）；kb_projects 不写审计边界维持。

- [x] **Step 1: 写失败集成测试**

`apps/mcp/test/mcp-project-access.int.spec.ts`（harness 照抄 `apps/mcp/test/mcp-tools.int.spec.ts`：`KB_IT=1` gate、createDataSource(kb_test)+runMigrations、夹具产品/项目/`sync_events` 行、InMemoryTransport + `registerTools(server, deps, ctx)`；cg/svn/run 用 fake——本 spec 不触达检索/diff 的成功路径，fake 只需兜底不抛）：

```typescript
// 夹具：产品 it-mpa-p；两个项目 it-mpa-vis / it-mpa-hid（各插一行 sync_events 满足外键无关，仅 projects 行即可）；
// users it-mpa-u1(user，在 vis 名单)/it-mpa-admin(admin)；
// 名单行：INSERT INTO project_user_access (project_id, user_id) VALUES (visId, u1Id)

async function makeClient(ctx: { userId: number; role: string }) {
  const server = new McpServer({ name: 'kb-mcp-pa-test', version: '0.0.0' });
  registerTools(server, deps, ctx);
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: 'vitest-client', version: '0.0.0' });
  await client.connect(c);
  return { client, server };
}

it('kb_projects：user 只回名单命中项目（total 收窄）；admin 全量', async () => {
  const { client: c1, server: s1 } = await makeClient({ userId: u1Id, role: 'user' });
  const r1 = (await c1.callTool({ name: 'kb_projects', arguments: {} })) as {
    isError?: boolean; structuredContent: { total: number; projects: Array<{ project: string }> };
  };
  expect(r1.isError).not.toBe(true);
  expect(r1.structuredContent.total).toBe(1);
  expect(r1.structuredContent.projects.map((p) => p.project)).toEqual(['it-mpa-p/it-mpa-vis']);
  await c1.close(); await s1.close();

  const { client: c2, server: s2 } = await makeClient({ userId: adminId, role: 'admin' });
  const r2 = (await c2.callTool({ name: 'kb_projects', arguments: {} })) as { structuredContent: { total: number } };
  expect(r2.structuredContent.total).toBeGreaterThanOrEqual(2);
  await c2.close(); await s2.close();
});

it('kb_explore 未授权项目：isError 且与「项目不存在」同文本，availableProjects 不泄露隐藏项目', async () => {
  const { client, server } = await makeClient({ userId: u1Id, role: 'user' });
  const r = (await client.callTool({
    name: 'kb_explore',
    arguments: { project: 'it-mpa-p/it-mpa-hid', mode: 'symbol', query: 'x' },
  })) as { isError?: boolean; content: Array<{ text: string }>; structuredContent: { availableProjects: string[] } };
  expect(r.isError).toBe(true);
  expect(r.content[0].text).toContain('项目不存在');
  expect(r.structuredContent.availableProjects).toEqual(['it-mpa-p/it-mpa-vis']);
  await client.close(); await server.close();
});

it('kb_svn_history 未授权项目：isError 同文本（log 动作）', async () => {
  const { client, server } = await makeClient({ userId: u1Id, role: 'user' });
  const r = (await client.callTool({
    name: 'kb_svn_history', arguments: { project: 'it-mpa-p/it-mpa-hid', action: 'log', limit: 5 },
  })) as { isError?: boolean; content: Array<{ text: string }> };
  expect(r.isError).toBe(true);
  expect(r.content[0].text).toContain('项目不存在');
  await client.close(); await server.close();
});

it('kb_explore 真不存在的项目：同样 isError「项目不存在」（与未授权不可区分）', async () => {
  const { client, server } = await makeClient({ userId: u1Id, role: 'user' });
  const r = (await client.callTool({
    name: 'kb_explore', arguments: { project: 'it-mpa-p/nope', mode: 'symbol', query: 'x' },
  })) as { isError?: boolean; content: Array<{ text: string }> };
  expect(r.isError).toBe(true);
  expect(r.content[0].text).toContain('项目不存在');
  await client.close(); await server.close();
});

it('admin 短路：kb_explore 直连任意项目不做名单判定（canAccess 内短路，索引未就绪提示照常）', async () => {
  const { client, server } = await makeClient({ userId: adminId, role: 'admin' });
  const r = (await client.callTool({
    name: 'kb_explore', arguments: { project: 'it-mpa-p/it-mpa-hid', mode: 'symbol', query: 'x' },
  })) as { isError?: boolean; content: Array<{ text: string }> };
  // admin 越过名单；hid 项目 index_status 未就绪时的提示是「索引未就绪」而非「项目不存在」
  expect(r.content[0].text).not.toContain('项目不存在');
  await client.close(); await server.close();
});
```

（夹具建项目时 `index_status='ready'` 且不建 .codegraph 目录时 kb_explore admin 路径会走索引断言——用例断言的是「不出现项目不存在」，两条分支都满足；如需确定性可照 mcp-tools 先例建假 .codegraph 库。）

- [x] **Step 2: 跑测试确认失败**

Run: `KB_IT=1 pnpm exec vitest run apps/mcp/test/mcp-project-access.int.spec.ts --no-file-parallelism`
Expected: FAIL——`registerTools` 的 ctx 类型缺 role（TS 编译错）或 kb_projects 未过滤 total=2。

- [x] **Step 3: 实现 MCP 拦截**

`apps/mcp/src/tools/types.ts`——import 行改 `import { listProjectMetas, type CliRunner, type Viewer } from '@kb/kb-core';`，接口与函数改为：

```typescript
/** 鉴权身份（每请求新建 server 时由 registerTools 闭包注入）；userId/role 只来自 PAT 鉴权，绝不取请求体 */
export interface ToolContext {
  userId: number;
  /** 'admin' | 'user'（verifyPat 的 users.role 原样透传）；非 'admin' 一律按 user 收敛 */
  role: string;
}

/** ToolContext → kb-core Viewer（group-project-access：MCP 与 REST 同源判定） */
export function toViewer(ctx: ToolContext): Viewer {
  return { id: ctx.userId, role: ctx.role === 'admin' ? 'admin' : 'user' };
}
```

`projectNotFoundOutput` 加第三参并透传：

```typescript
export async function projectNotFoundOutput(deps: ToolDeps, ref: string | number, viewer?: Viewer): Promise<ToolOutput> {
  const metas = await listProjectMetas(deps.ds, viewer);
  const available = metas.map((m) => `${m.productSlug}/${m.projectSlug}`);
  return {
    isError: true,
    text: `项目不存在（引用：${String(ref)}）。可用项目：${available.length > 0 ? available.join('、') : '（暂无）'}。项目引用须为「产品/项目」双段 slug 或数字 id。`,
    structuredContent: { ref: String(ref), availableProjects: available },
  };
}
```

`apps/mcp/src/tools/kb-explore.ts`——import 改 `import { canAccess, FtsUnavailableError, IndexNotReadyError, Retrieval, assertIndexReady, resolveProject, toHitDto, workdirOf, type HitDtoLike } from '@kb/kb-core';`，import types 行补 `toViewer`；签名 `_ctx` 改名 `ctx`（真正使用了），函数开头改为：

```typescript
export async function kbExplore(deps: ToolDeps, ctx: ToolContext, input: KbExploreInput): Promise<ToolOutput> {
  const viewer = toViewer(ctx);
  const row = await resolveProject(deps.ds, input.project);
  if (!row) return projectNotFoundOutput(deps, input.project, viewer);
  // group-project-access：未授权与不存在同文本（design §2.4）；admin 在 canAccess 内短路
  if (!(await canAccess(deps.ds, viewer, row.id))) return projectNotFoundOutput(deps, input.project, viewer);
  ...  // 其余不动
```

`apps/mcp/src/tools/kb-svn-history.ts`——同法：import `canAccess` + `toViewer`，`_ctx` 改 `ctx`，`resolveProject` 之后、`const project = ...` 之前插：

```typescript
  const viewer = toViewer(ctx);
  if (!(await canAccess(deps.ds, viewer, row.id))) return projectNotFoundOutput(deps, input.project, viewer);
```

`apps/mcp/src/tools/kb-projects.ts` 改为：

```typescript
import { listProjectMetas } from '@kb/kb-core';
import { toViewer, type ToolContext, type ToolDeps, type ToolOutput } from './types';

/**
 * kb_projects：项目元信息清单（只读）。
 * group-project-access：user 只回其可访问项目（total 同步收窄，design §2.4）。
 * **不写审计**（§13.6 已知边界）：sync_events.project_id NOT NULL，本工具不归属任何单一项目。
 */
export async function kbProjects(deps: ToolDeps, ctx: ToolContext): Promise<ToolOutput> {
  const metas = await listProjectMetas(deps.ds, toViewer(ctx));
  ...  // 既有 map/text/return 三段原样不动
}
```

`apps/mcp/src/tools/register.ts` 最后一处注册改为：

```typescript
  server.registerTool('kb_projects', {
    title: '项目清单',
    description: '列出知识库全部项目：项目引用（产品/项目 slug）、索引状态与最近同步版本，用于确定其他工具的 project 参数。（只读）',
  }, () => runWithAudit(deps, ctx, 'kb_projects', () => kbProjects(deps, ctx)));
```

`apps/mcp/src/main.ts` 的 makeServer 改为：

```typescript
  const makeServer = (identity: PatIdentity): McpServer => {
    const server = new McpServer({ name: 'kb', version: '0.1.0' });
    registerTools(server, deps, { userId: identity.userId, role: identity.role });
    return server;
  };
```

既有测试编译必改点（ToolContext.role 必填）：
- `apps/mcp/test/mcp-tools.int.spec.ts:170`：`registerTools(server, deps, { userId: 1 });` → `registerTools(server, deps, { userId: 1, role: 'admin' });`（该 spec 的夹具项目不在任何名单里，用 admin 保证既有断言全部不变）。
- `apps/mcp/test/mcp-smoke.int.spec.ts:139`：同样补 `role: 'admin'`。

- [x] **Step 4: 跑测试确认通过**

Run: `KB_IT=1 pnpm exec vitest run apps/mcp/test/mcp-project-access.int.spec.ts --no-file-parallelism`
Expected: PASS（5 个用例绿）。

Run: `KB_IT=1 pnpm exec vitest run apps/mcp/test/mcp-tools.int.spec.ts --no-file-parallelism`
Expected: PASS（既有用例零回归——admin ctx 下行为不变）。

Run: `pnpm test:unit`
Expected: 全绿。

- [x] **Step 5: 提交**

```bash
git add apps/mcp/src/tools/types.ts apps/mcp/src/tools/kb-explore.ts apps/mcp/src/tools/kb-svn-history.ts apps/mcp/src/tools/kb-projects.ts apps/mcp/src/tools/register.ts apps/mcp/src/main.ts apps/mcp/test/mcp-tools.int.spec.ts apps/mcp/test/mcp-smoke.int.spec.ts apps/mcp/test/mcp-project-access.int.spec.ts
git commit -m "feat(mcp): 三工具按项目名单受限（kb_projects 过滤 + kb_explore/kb_svn_history 未授权同文本）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: REST 拦截矩阵集成测试（逐端点族 × {未授权 404 同形 / 成员放行 / admin 全量}）

**Files:**
- Create: `apps/api/test/project-access-matrix.int.spec.ts`

**Interfaces:**
- Consumes: Task 3-6 的全部拦截面（守卫 + 断言 + 过滤）。
- Produces: tasks.md 3.4 的矩阵证据（每端点族一枚用例，防「新增路由无防线」的固有权衡，Design §9）。

- [x] **Step 1: 写矩阵集成测试**

夹具（harness 同 Task 3/5）：产品 `it-pmx-p`、项目 `it-pmx-proj`（`ready`/`ready`）；`it-pmx-admin`(admin)/`it-pmx-u1`(user, 在名单)/`it-pmx-u2`(user, 不在名单)；名单行只给 u1；插一条评审行（取 reviewId）与一条 u1 的 qa 会话（取 sessionId，直接 INSERT）。核心断言器与路由表（写死在测试里）：

```typescript
  /** 断言器：u2（未授权）必须得到与「项目不存在」逐字一致的 404；u1（成员）不得得到该同形 404 */
  const assertFace = async (doReq: (cookie: string) => request.Test) => {
    const r2 = await doReq(user2Cookie);
    expect(`${doReq.name}: ${r2.status}`).toBe(`${doReq.name}: 404`);
    expect(r2.body).toEqual({ message: '项目不存在' });
    const r1 = await doReq(user1Cookie);
    expect(!(r1.status === 404 && r1.body?.message === '项目不存在')).toBe(true);
    const ra = await doReq(adminCookie);
    expect(!(ra.status === 404 && ra.body?.message === '项目不存在')).toBe(true);
  };

  it.each([
    ['GET /projects/:id', (c: string) => req().get(`/projects/${pid}`).set('Cookie', c)],
    ['GET :id/commits', (c: string) => req().get(`/projects/${pid}/commits`).set('Cookie', c)],
    ['GET :id/commits/:rev/diff', (c: string) => req().get(`/projects/${pid}/commits/1/diff`).set('Cookie', c)],
    ['GET :id/compare', (c: string) => req().get(`/projects/${pid}/compare?from=1&to=2`).set('Cookie', c)],
    ['POST :id/commits/:rev/review', (c: string) => req().post(`/projects/${pid}/commits/1/review`).set('Cookie', c)],
    ['GET :id/search', (c: string) => req().get(`/projects/${pid}/search?q=x`).set('Cookie', c)],
    ['GET :id/symbols/:name/callers', (c: string) => req().get(`/projects/${pid}/symbols/main/callers`).set('Cookie', c)],
    ['GET :id/symbols/:name/callees', (c: string) => req().get(`/projects/${pid}/symbols/main/callees`).set('Cookie', c)],
    ['GET :id/tree', (c: string) => req().get(`/projects/${pid}/tree`).set('Cookie', c)],
    ['GET :id/file', (c: string) => req().get(`/projects/${pid}/file?path=x.c`).set('Cookie', c)],
    ['GET :id/commits/:rev/impact', (c: string) => req().get(`/projects/${pid}/commits/1/impact`).set('Cookie', c)],
    ['POST projects/:id/qa', (c: string) => req().post(`/projects/${pid}/qa`).set('Cookie', c).send({ sessionId: 1, question: 'x' })],
    ['GET /reviews/:id', (c: string) => req().get(`/reviews/${reviewId}`).set('Cookie', c)],
    ['GET /reviews/:id/comments', (c: string) => req().get(`/reviews/${reviewId}/comments`).set('Cookie', c)],
    ['POST /reviews/:id/comments', (c: string) => req().post(`/reviews/${reviewId}/comments`).set('Cookie', c).send({ body: 'x' })],
    ['GET /reviews/:id/diff', (c: string) => req().get(`/reviews/${reviewId}/diff`).set('Cookie', c)],
    ['GET /reviews/:id/files', (c: string) => req().get(`/reviews/${reviewId}/files`).set('Cookie', c)],
    ['POST /reviews/:id/transition', (c: string) => req().post(`/reviews/${reviewId}/transition`).set('Cookie', c).send({ to: 'reviewing' })],
    ['POST /qa/sessions', (c: string) => req().post('/qa/sessions').set('Cookie', c).send({ projectId: pid })],
  ] as Array<[string, (c: string) => request.Test]>)('%s：u2 404 同形 / u1 与 admin 放行', async (_name, doReq) => {
    await assertFace(doReq);
  });
```

**成员侧断言口径说明（写给实现者，防误判）**：u1/admin 的「放行」断言只排除**同形 404**（`404 + message==='项目不存在'`）。部分端点在夹具数据下会得到其它合法形态：`commits/:rev/diff` 对无提交数据可能 404/503（svn 不可达）、`transition` 非指派人 403、`POST qa` 无有效会话 404「会话不存在」——这些**都不是**泄露，允许出现；断言器已按此设计。但以下两个用例要**正向**断言成功形态（它们是纯读路径、夹具已备好）：

```typescript
  it('GET /projects/:id：u1 成员 → 200 且 body.slug 正确', async () => {
    const r = await req().get(`/projects/${pid}`).set('Cookie', user1Cookie);
    expect(r.status).toBe(200);
    expect((r.body as { slug: string }).slug).toBe('it-pmx-proj');
  });

  it('GET :id/search：u1 成员 → 200（空结果合法，索引库缺省时回空命中）', async () => {
    const r = await req().get(`/projects/${pid}/search?q=x`).set('Cookie', user1Cookie);
    expect(r.status).toBe(200);
  });

  it('id 非整数（如 /projects/abc）→ u1/u2/admin 一律守卫内 404 同形（先于 ParseIntPipe）', async () => {
    for (const c of [user1Cookie, user2Cookie, adminCookie]) {
      const r = await req().get('/projects/abc').set('Cookie', c);
      expect(r.status).toBe(404);
      expect(r.body).toEqual({ message: '项目不存在' });
    }
  });
```

注意 `POST :id/commits/:rev/review`、`POST /reviews/:id/transition` 会对库有写副作用（u1 命中时）——用例顺序内 u1 的 transition 若成功会改评审状态，afterAll 清理夹具按项目/用户级联删即可，无需逐行回滚（共享 kb_test 库串行执行，spec 内自洽）。

afterAll：删 `it-pmx-%` users、`it-pmx-p` 产品下项目、产品行（qa 会话/评审/名单随项目级联删）。

- [x] **Step 2: 跑测试（Task 9）**

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/project-access-matrix.int.spec.ts --no-file-parallelism`
Expected: PASS（19 枚矩阵用例 + 3 枚补充用例全绿；若某族失败即对应任务实现缺口——回该任务修实现，不改矩阵断言）。

- [x] **Step 3: 提交**

```bash
git add apps/api/test/project-access-matrix.int.spec.ts
git commit -m "test(api): 项目访问拦截矩阵集成测试（16+ 端点族 × 未授权 404 同形/成员放行/admin 全量）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 10: 既有集成测试夹具适配（白名单收紧导致的预期红转绿）

**Files:**
- Modify: `apps/api/test/sync-trigger.int.spec.ts`（beforeAll 补名单行）
- Modify: `apps/api/test/subscriptions.int.spec.ts`（beforeAll 补名单行）
- Modify: `apps/api/test/qa.int.spec.ts`（`makeProject()` 补名单行）

**Interfaces:**
- Consumes: Task 1 表。这三个 spec 的既有断言**一行不改**——只补夹具让「user 直连项目」的前置条件（在名单）重新成立。
- Produces: 既有集测与白名单语义共存（Task 13 全量回归的前置）。

背景（写给实现者）：Task 4/5 上线守卫后，这三个 spec 里 role=user 的夹具用户直连项目级路由会被 404 拦截——这不是测试债，是白名单语义的正确行为；适配 = 在夹具里把该用户加进对应项目的名单。

- [x] **Step 1: 修改三个 spec 的夹具（各一处 INSERT）**

1. `apps/api/test/sync-trigger.int.spec.ts`——beforeAll 里建完 `pid`（fgv100 夹具项目）与 users `sa`(admin)/`su`(user) 之后（约 `:34-53` 区域，`userCookie = await login('su', 'pw2');` 之前）追加：

```typescript
    // group-project-access：'su' 是 user 角色，直连 GET /projects/:id 与项目级接口须在名单内
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username='su' ON CONFLICT DO NOTHING`,
      [pid],
    );
```

（该 spec 用例 9 附近：`GET /projects` with userCookie 断言 pid 可见——名单行使该断言维持原值。）

2. `apps/api/test/subscriptions.int.spec.ts`——beforeAll 里 `pid = ...` 取回之后（约 `:71`）追加：

```typescript
    // group-project-access：POST /subscriptions（body projectId）要求项目可见——把两个 user 加进名单
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username IN ('it-sub-u1', 'it-sub-u2') ON CONFLICT DO NOTHING`,
      [pid],
    );
```

3. `apps/api/test/qa.int.spec.ts`——`makeProject()` 内（`const id = ...` 取回项目 id 之后、`return id;` 之前）追加：

```typescript
    // group-project-access：POST /qa/sessions 与 POST projects/:id/qa 要求项目可见——
    // 本 spec 两个 user（it-t9-a / it-t9-b）都要能建会话/问答
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username IN ('it-t9-a', 'it-t9-b') ON CONFLICT DO NOTHING`,
      [id],
    );
```

- [x] **Step 2: 逐个跑确认绿**

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/sync-trigger.int.spec.ts --no-file-parallelism`
Expected: PASS（既有断言零改动全绿）。

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/subscriptions.int.spec.ts --no-file-parallelism`
Expected: PASS。

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/qa.int.spec.ts --no-file-parallelism`
Expected: PASS。

（若还有其它集成 spec 因夹具 user 直连项目级路由变红：同法在该 spec 夹具补名单行——判定标准就是「断言写的是收紧前的全量可见行为且用户是 role=user」。main 既有 11 例集成失败清单里的用例**不在**此列（它们在 base-ref 06a9797 上就红，属已实证测试债，硬约束 6），不得借本任务清偿。）

- [x] **Step 3: 提交**

```bash
git add apps/api/test/sync-trigger.int.spec.ts apps/api/test/subscriptions.int.spec.ts apps/api/test/qa.int.spec.ts
git commit -m "test(api): 既有集成夹具适配白名单（user 夹具用户补名单行，断言零改动）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 11: web——api.ts 名单读写调用 + ProjectDetailView「可访问用户」段

**Files:**
- Modify: `apps/web/src/api.ts`（文件末尾用户管理段之后追加）
- Modify: `apps/web/src/views/ProjectDetailView.vue`（aside 内 AI 初审卡之后插名单卡；script 补状态与函数）

**Interfaces:**
- Consumes: Task 6 端点（`GET/PUT /admin/projects/:id/access`）；既有 `searchUsers(q)`（api.ts:371，选人复用，tasks.md 前置依赖）；既有 `UserAdminItem` 类型；`.ai-settings` 卡片样式先例（ProjectDetailView.vue:167-171）；aiCfg 首次初始化防覆盖先例（:117-126）。
- Produces:
  - `interface ProjectAccessItem { userId: number; username: string; addedAt: string }`
  - `getProjectAccess(id: number): Promise<{ users: ProjectAccessItem[] }>`
  - `putProjectAccess(id: number, userIds: number[]): Promise<{ users: ProjectAccessItem[] }>`
  - ProjectDetailView 名单段：仅 admin 可见（`v-if="isAdmin"`）；el-tag 当前名单（closable 移除）+ 远程搜索 el-select（300ms 防抖）添加 + 保存按钮 PUT 全量；编辑副本独立拉取、独立于 5s 项目轮询（delta spec「名单段操作闭环」）。

- [x] **Step 1: api.ts 追加（文末「用户管理」段之后）**

```typescript
// ---------------------------------------------------------------------------
// 项目访问白名单（group-project-access；端点是 /admin/projects/:id/access 读写两件套）
// ---------------------------------------------------------------------------

/** 名单一行：userId/username/加入时间——服务端 JOIN users 回显，无任何敏感字段 */
export interface ProjectAccessItem {
  userId: number;
  username: string;
  addedAt: string;
}

/** 当前名单（admin；ORDER BY userId）。项目不存在 → 404 */
export function getProjectAccess(id: number): Promise<{ users: ProjectAccessItem[] }> {
  return api.get<{ users: ProjectAccessItem[] }>(`/admin/projects/${id}/access`).then((r) => r.data);
}

/** 全量替换：userIds 即该项目替换后的完整名单（空数组 = 清空 → 收紧为仅 admin）。
 *  校验/级联（移除用户连带删其订阅）都在服务端事务内，前端只提交完整数组。 */
export function putProjectAccess(id: number, userIds: number[]): Promise<{ users: ProjectAccessItem[] }> {
  return api.put<{ users: ProjectAccessItem[] }>(`/admin/projects/${id}/access`, { userIds }).then((r) => r.data);
}
```

- [x] **Step 2: ProjectDetailView 模板插入（aside 内、AI 初审 `</div>` 之后、`el-collapse` 之前）**

```vue
        <!-- 可访问用户白名单（admin）：范式同 AI 初审设置段；保存按整体替换生效（design §6） -->
        <div v-if="isAdmin" class="ai-settings">
          <div class="ai-settings-title">可访问用户</div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px">
            <el-tag v-for="u in accessDraft" :key="u.userId" closable size="small" @close="removeAccess(u.userId)">{{ u.username }}</el-tag>
            <span v-if="accessDraft.length === 0" class="loc">未配置（仅管理员可见）</span>
          </div>
          <div class="ai-settings-row" style="margin-top: 6px">
            <el-select v-model="accessPick" filterable remote :remote-method="searchAccessUsers" :loading="accessSearching"
              placeholder="搜索用户名添加" size="small" style="width: 170px" clearable>
              <el-option v-for="u in accessOptions" :key="u.id" :label="u.username" :value="u.id" />
            </el-select>
            <el-button size="small" :disabled="!accessPick" @click="addAccess">添加</el-button>
            <el-button size="small" type="primary" :loading="accessSaving" :disabled="!accessDirty" @click="saveAccess">保存</el-button>
          </div>
          <div class="loc ai-settings-hint">保存按整体替换生效：提交的名单即该项目全部可访问用户；移除用户会同时清除其对该项目的订阅</div>
        </div>
```

- [x] **Step 3: script 补状态与函数**

import 行改为（补 4 个 api 导入；`computed` 已在既有 import 中）：

```typescript
import { api, getProjectAccess, putProjectAccess, searchUsers, updateProjectAiConfig, type AiEngineName, type CommitItem, type CommitsPage, type ProjectAccessItem, type UserAdminItem } from '../api';
```

在 `saveAiCfg` 函数之后插入：

```typescript
// —— 可访问用户白名单（admin，group-project-access）：编辑副本独立拉取一次，
//    独立于 5s 项目轮询（同 aiCfg 防覆盖口径——服务端值只在保存成功后才回来）——
const accessItems = ref<ProjectAccessItem[]>([]);   // 服务端现状（dirty 判定基准）
const accessDraft = ref<ProjectAccessItem[]>([]);   // 本地编辑副本（tag 增删作用于此）
let accessInit = false;
const accessPick = ref<number | null>(null);
const accessOptions = ref<UserAdminItem[]>([]);
const accessSearching = ref(false);
const accessSaving = ref(false);
let accessSearchTimer: ReturnType<typeof setTimeout> | null = null;

const accessDirty = computed(() =>
  accessDraft.value.map((u) => u.userId).join(',') !== accessItems.value.map((u) => u.userId).join(','));

async function loadAccess(): Promise<void> {
  try {
    const r = await getProjectAccess(Number(id));
    accessItems.value = r.users;
    if (!accessInit) {
      accessDraft.value = r.users.map((u) => ({ ...u }));
      accessInit = true;
    }
  } catch {
    // 非 admin（403）或项目已删：名单段本就 v-if="isAdmin"，空态即可，不打扰页面
  }
}

/** 选人远程搜索（300ms 防抖，复用 GET /admin/users?q=——UserManageView 同款范式） */
function searchAccessUsers(q: string): void {
  if (accessSearchTimer) clearTimeout(accessSearchTimer);
  accessSearchTimer = setTimeout(async () => {
    accessSearching.value = true;
    try {
      accessOptions.value = await searchUsers(q.trim());
    } finally {
      accessSearching.value = false;
    }
  }, 300);
}

function addAccess(): void {
  const u = accessOptions.value.find((x) => x.id === accessPick.value);
  if (u && !accessDraft.value.some((d) => d.userId === u.id)) {
    accessDraft.value = [...accessDraft.value, { userId: u.id, username: u.username, addedAt: '' }];
  }
  accessPick.value = null;
}

function removeAccess(userId: number): void {
  accessDraft.value = accessDraft.value.filter((u) => u.userId !== userId);
}

/** 保存 = PUT 全量替换（服务端事务：精确增删 + 级联删订阅 + 审计）；成功后以服务端回显覆盖两份本地态 */
async function saveAccess(): Promise<void> {
  accessSaving.value = true;
  try {
    const r = await putProjectAccess(Number(id), accessDraft.value.map((u) => u.userId));
    accessItems.value = r.users;
    accessDraft.value = r.users.map((u) => ({ ...u }));
    ElMessage.success('可访问用户名单已保存');
  } catch (e) {
    const msg = (e as { response?: { data?: { message?: string } } }).response?.data?.message;
    ElMessage.error(msg || '保存失败（需要管理员权限）');
  } finally {
    accessSaving.value = false;
  }
}
```

`onMounted` 改为（`isAdmin.value = ...` 之后、`await refresh();` 之前插一行）：

```typescript
onMounted(async () => {
  isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
  if (isAdmin.value) await loadAccess();
  await refresh();
  timer = setInterval(refresh, 5000);
});
```

- [x] **Step 4: 构建验证（web 无单测，构建即类型闸）**

Run: `pnpm --filter @kb/web build`
Expected: exit 0（vite build + vue-tsc 类型检查通过；workspace 运行时值导入的 commonjs include 已在 vite.config 处理，见仓库记档）。

- [x] **Step 5: 手动冒烟（dev 环境，3 分钟走查）**

Run: `pnpm dev:api`（另终端）+ `pnpm dev:web`，浏览器 :5173 以 admin 登录 → 任一项目详情 → 右栏「项目资料」见「可访问用户」卡：搜索添加用户 → 保存 → tag 回显；移除 → 保存 → 消失；user 账号登录 → 无此卡。
Expected: 闭环可用（delta spec「名单段操作闭环」）。

- [x] **Step 6: 提交**

```bash
git add apps/web/src/api.ts apps/web/src/views/ProjectDetailView.vue
git commit -m "feat(web): 项目详情可访问用户白名单管理段（admin，整体替换保存，选人复用用户搜索）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 12: ProjectListView user 侧分组缺陷修复（Design §4.3 顺手修复）

**Files:**
- Modify: `apps/web/src/views/ProjectListView.vue`（`groups` computed，当前 `:31-33`）

**Interfaces:**
- Consumes: `ProjectViewDto.productSlug`（项目行自带产品 slug）。
- Produces: user 视图按项目行自分组（白名单上线后 user 主视图可用的前置缺陷修复）；admin 分支行为不变。

缺陷（写给实现者）：现状 `groups` 恒 map `products.value`，而 user 分支的 `refresh()` 从不填 `products`（user 调 `/admin/products` 是 403）⇒ user 恒空分组、渲染不出任何行——白名单收窄列表后这就是 user 的主视图，必须修。

- [x] **Step 1: 改 `groups` computed**

```typescript
/** 分组：admin 用产品接口的完整清单（含空产品）；user 不拉 /admin/products（403），
 *  由项目行 productSlug 自分组（产品名展示退化为 slug——user 侧本就只见名单内项目）。 */
const groups = computed(() => {
  if (isAdmin.value) {
    return products.value.map((p) => ({ product: p, projects: projects.value.filter((x) => x.productSlug === p.slug) }));
  }
  const bySlug = new Map<string, ProjectViewDto[]>();
  for (const proj of projects.value) {
    const list = bySlug.get(proj.productSlug) ?? [];
    list.push(proj);
    bySlug.set(proj.productSlug, list);
  }
  return [...bySlug.entries()].map(([slug, ps]) => ({ product: { slug, name: slug } as ProductViewDto, projects: ps }));
});
```

（`ProductViewDto` 的类型断言 `as ProductViewDto` 是刻意的：模板只读 `product.name/slug` 两字段，user 分支构造的瘦身对象满足该使用面。）

- [x] **Step 2: 构建验证 + 手动走查**

Run: `pnpm --filter @kb/web build`
Expected: exit 0。

手动（dev 环境）：user 账号（在名单）登录 → 项目列表页能看到按 productSlug 分组的项目行；admin 视图与原先一致。
Expected: user 侧行可见（此前恒空）。

- [x] **Step 3: 提交**

```bash
git add apps/web/src/views/ProjectListView.vue
git commit -m "fix(web): 项目列表 user 侧按 productSlug 自分组（user 不拉 /admin/products 致恒空分组的既有缺陷）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 13: 全量回归 + 冒烟

**Files:**
- 无新文件（只跑命令与核对；若发现回归，回对应任务修实现，不在本任务塞实现改动）

**Interfaces:**
- Consumes: Task 1-12 全部交付物。
- Produces: tasks.md 5.2 的证据（单测全绿 + 相关集成全绿 + 冒烟 PASS）。

- [x] **Step 1: 全量单测（硬约束 6）**

Run: `pnpm test:unit`（仓根）
Expected: 全绿（基线 996 + 本 change 新增：kb-core 8 + guard 6 + access.service 4 ≈ 1018 上下；零回归）。

- [x] **Step 2: 本 change 全部集成测试**

Run（逐个，串行）:

```bash
KB_IT=1 pnpm exec vitest run apps/api/test/project-access-list.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/api/test/project-access-body.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/api/test/project-access-admin.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/api/test/project-access-matrix.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/mcp/test/mcp-project-access.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/mcp/test/mcp-tools.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/api/test/sync-trigger.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/api/test/subscriptions.int.spec.ts --no-file-parallelism
KB_IT=1 pnpm exec vitest run apps/api/test/qa.int.spec.ts --no-file-parallelism
```

Expected: 全部 PASS。

- [x] **Step 3: 冒烟**

Run: `API_URL=http://127.0.0.1:3100 pnpm smoke`（dev 全栈在跑：`pnpm dev:pg && pnpm migrate`，api/worker/mcp/web 各 dev 进程）
Expected: health + queue 检查全 PASS。

- [x] **Step 4: 集成面差异核对（测试债对照）**

跑一次 `KB_IT=1 pnpm test:int` 全集，对照 base-ref `06a97974287951dafcd9ca924fde65b3f33040a7` 上已实证的 11 例 main 既有失败清单：除那 11 例外**不得新增失败**（硬约束 6）；若新增，回对应任务修。

- [x] **Step 5: 提交（证据记录进 commit message）**

```bash
git commit --allow-empty -m "chore(comet): 全量回归通过（单测全绿 + 集成零新增失败 + 冒烟 PASS）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 14: 文档（升级须知）+ 验收走查

**Files:**
- Create: `docs/kb-platform/project-access-guide.md`

**Interfaces:**
- Consumes: Design §7（迁移与上线）；delta spec 全部场景。
- Produces: tasks.md 5.3 文档 + 5.1 验收走查记录。

- [x] **Step 1: 写使用说明文档**

`docs/kb-platform/project-access-guide.md`（章节与要点写死如下，正文按要点展开成文）：

```markdown
# 项目访问白名单使用说明

## 语义
- 项目默认仅管理员（admin）可见；普通用户（user）须被加入该项目的「可访问用户」名单。
- 名单变更即时生效：添加后立即可见可进入；移除后立即失去可见性与访问，其对该项目的订阅一并清除（不再收到动态推送）。
- 未授权访问与「项目不存在」返回完全相同的 404（防枚举，不泄露项目存在性）。
- 管理员恒可见全部项目，管理端接口不受名单影响。
- 停用用户保留名单：账号重新启用后无需重新添加即恢复访问。

## 操作路径
项目详情页右侧「项目资料」→「可访问用户」（仅 admin 可见）：搜索用户名添加、点 × 移除、保存即整体替换生效。

## API
- `GET /admin/projects/:id/access` → `{ users: [{ userId, username, addedAt }] }`
- `PUT /admin/projects/:id/access`，body `{ userIds: number[] }`（全量替换；空数组 = 清空名单）
- 审计：sync_events kind='project-access'（detail 只有用户 id/username）。

## 覆盖面
REST：项目列表/详情、提交历史、diff/对比、检索（符号/全文/调用链）、文件浏览、影响面、QA（问答与会话）、订阅、评审。MCP：kb_projects（列表过滤）、kb_explore / kb_svn_history（未授权同文本拒绝）。

## 升级须知（D5，务必先读）
1. 部署顺序：migration → api → web。
2. **上线瞬间全部存量项目对所有普通用户不可见——这是预期行为（存量收紧）**；恢复访问的唯一途径是逐项目由管理员添加可访问用户。
3. 无新增环境变量；无数据回填。
4. 回滚：代码回滚即恢复全量可见（project_user_access 表保留无害；migration 单独回滚用 `pnpm --filter @kb/db migration:revert`）。
5. 已知边界：被移除用户的历史站内信与已指派给他的评审不自动清理（评审无法打开/流转会得到 404，滞留至既有超时升级处理）。
```

- [x] **Step 2: 浏览器验收走查（tasks.md 5.1，3 测试账号）**

dev 全栈（`pnpm dev:pg && pnpm migrate` + api/worker/mcp/web）+ 浏览器，逐项核对并在 commit message 里记录结果：

1. 未配置名单的项目：仅 admin 可见（user 列表不含）；
2. admin 在项目详情「可访问用户」添加用户甲 → 甲立即可见该项目、可进入详情/历史/浏览/检索；
3. 移除甲 → 甲的列表立即不含该项目；甲直连项目详情/历史 URL → 404 页面（服务端 `404 {message:'项目不存在'}`）；甲对该项目的订阅消失；
4. 用户乙（从未入名单）恒不见该项目；直连同 404；
5. admin 恒全量，管理端操作不受影响；
6. MCP 受限：以甲的 PAT 调 kb_projects 只见授权项目；kb_explore 访问未授权项目得到与「项目不存在」一致的错误文本。

Expected: 六项全过。

- [x] **Step 3: 提交**

```bash
git add docs/kb-platform/project-access-guide.md
git commit -m "docs(kb-platform): 项目访问白名单使用说明（含升级须知：上线即收紧、逐项目添加用户、回滚口径）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 自查清单（计划编写者已执行；执行者不必重做）

1. **Spec 覆盖**：delta spec 五个 Requirement → 名单管理（Task 6 实现 / Task 7 验证）、默认封闭可见性（Task 3 实现 / Task 3+7 验证）、未授权统一拦截（Task 4+5+8 实现 / Task 9+8 验证）、上线存量收紧（Task 1 零回填天然成立 / Task 7 未配置态用例 + Task 14 升级须知）、白名单管理界面（Task 11 实现 / Task 14 走查）。全部场景（整体替换一次性生效、添加即时生效、移除即时失效+订阅清除、停用保留、非管理员 403、未配置不可见、成员列表过滤、admin 不受限、直连 404、MCP 受限、存量收紧、名单段闭环）均有一一对应用例。
2. **tasks.md 覆盖**：1.1→T1、1.2→T2、2.1/2.2→T6、2.3→T7、3.1→T3、3.2→T4+T5、3.3→T8、3.4→T9、4.1/4.2→T11、5.1→T14、5.2→T13（前置夹具适配 T10）、5.3→T14；另含 Design §4.3 指定的 ProjectListView 顺手修复（T12）。14/14 全覆盖。
3. **占位符**：全文无 TBD/TODO/「稍后实现」；所有代码步骤给出完整代码；所有测试步骤给出断言文案与期望结果。
4. **任务间一致性**：`Viewer`/`canAccess`/`visibleProjectIds`/`parseUserIds`/`ProjectAccessGuard`/`toViewer`/`getProjectAccess`/`putProjectAccess`/`ProjectAccessItem` 在定义任务与消费任务中签名一致；「项目不存在」错误文案在守卫/断言/service 三处逐字一致（硬约束 2）；同文件多处改动均归入同一任务或明确先后（qa.controller.ts：T4 挂守卫 → T5 传 viewer；projects.read.controller.ts：T3 传 viewer → T4 挂守卫）。
