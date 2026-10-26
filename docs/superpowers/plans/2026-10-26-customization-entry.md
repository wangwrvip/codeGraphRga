---
change: customization-entry
design-doc: docs/superpowers/specs/2026-10-26-customization-entry-design.md
base-ref: 94972ada45f6263efb0c601a540d22e7ed143f84
archived-with: 2026-10-26-customization-entry
---

# 定制录入员（customization-entry）实施计划

> **For agentic workers:** 本计划是**前瞻计划**（实现尚未开始）。REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本计划在 Comet Classic 的 Build 阶段执行（active change = `customization-entry`，见 `.comet/current-change.json`）；阶段守卫放行普通实现写入。

**Goal:** 平台新增第三档角色 `customizer`（专职定制录入员）——他不接触任何项目，凭「设备型号 → 自动落到对应项目台账」完成定制条目的创建与自己条目的维护；管理员在专用配置页为项目登记设备型号。

**Architecture:** 三层落地，全部增量：数据层（迁移 `1760000000017`：`projects.models TEXT[]` + `customizations.created_by`，entity 同步）→ API 层（角色扩档**零迁移**纯代码同步；`PATCH /admin/projects/:id` 扩 `models` 字段进 `INFRA_FIELDS`；新顶层模块 `apps/api/src/customization-entry/` 四端点 `@Roles('admin','customizer')`，条目创建/编辑全部委托既有 `customizations.service`（新公开方法 `createAs` 写 `created_by`，审计 detail 加 `via:'entry'`））→ Web 层（录入页 `/customization-entry`「协作」组 + 型号配置页 `/customization-models`「管理」组 admin-only + 用户管理角色下拉 + 路由守卫/菜单）。

**Tech Stack:** NestJS（api）、TypeORM 迁移（原生 SQL up/down）、Vue3 + Element Plus 2.9（web）、Vitest（单测）、curl（API E2E）、Playwright chromium-1187（UI 走查，脚本放 `/tmp/kb-e2e`，同 customization-ledger 惯例）。

**Spec:** `docs/superpowers/specs/2026-10-26-customization-entry-design.md`（裁决依据；背景另见 open 阶段产物 `openspec/changes/customization-entry/{proposal,design,tasks}.md` 与 specs/ 两份 delta）

## 与 tasks.md 五组的对应

| tasks.md 组 | 本计划 Task |
|---|---|
| 1. 数据层与共享 | Task 1（迁移+entity）、Task 2（角色类型扩档落点清单，跨组1/组2） |
| 2. API | Task 2（assertRole 放行）、Task 3（projects.models）、Task 4（createAs/via）、Task 5（entry 模块+单测）、Task 6（角色隔离矩阵） |
| 3. Web | Task 7（api.ts+纯函数）、Task 8（录入页）、Task 9（型号配置页）、Task 10（用户管理+路由菜单+spec） |
| 4. 文档 | Task 11 |
| 5. 验证 | Task 12 |

## 复用前例（customization-ledger，上一 change，已归档）

上一 change 的产物是本计划的**直接参照**，执行者应先读这些文件再动手：

- **计划模板**：`docs/superpowers/plans/2026-10-23-customization-ledger.md`（任务结构、验证记录方式；注意它是补挂记录，本计划是前瞻计划，checkbox 均为 `- [ ]`）。
- **API 模块**：`apps/api/src/customizations/`（controller + service + dto + module 四件套结构、fake DataSource 的 service spec 写法、`assertWritable`/`requireEntry`/`parsePayload`/`insertEntry` 等私有件、归一函数族）。本计划 Task 4/5 直接在它之上扩展，**不复制归一与创建逻辑**（Design Doc 决策 4）。
- **Web 组件**：`apps/web/src/components/CustomizationFormDialog.vue`（Task 8 的 `EntryFormDialog.vue` 改造自它：表单字段、docLinks 行编辑、保存反馈全部同款，差异=型号单选下拉 + 提交走全局面 API）；`apps/web/src/views/CustomizationLedgerView.vue`（el-table 列形态、`STATUS_LABELS` 用法、「原地 `Object.assign` 更新行」的坑——splice 替换行对象会让 el-table 清当前行）。
- **纯函数模式**：`apps/web/src/views/ledger-view-model.ts` + 同名 spec（Task 7 的 `entry-view-model.ts` 同范式）。
- **路由/菜单**：`apps/web/src/routes.ts`（静态段路由不受 `/browse` 通配影响的注释与断言）、`apps/web/src/router.ts`（`meta.admin` 守卫先例，Task 10 加 `meta.roles`）、`apps/web/src/routes.spec.ts` / `nav.spec.ts` 断言写法。
- **INFRA_FIELDS 前置闸**：`apps/api/src/projects/projects-delegation.spec.ts`（「非 admin 提交基础设施字段 → 403 且零查库」的断言先例，Task 3 的 spec 直接沿用）。
- **E2E 惯例**：curl 全链路 + Playwright chromium-1187 脚本与截图放 `/tmp/kb-e2e`（不入库）。

## Global Constraints

- 产物语言 zh-CN；面向用户的错误/提示文案一律中文。本 change 已核定的关键文案（逐字使用）：
  - 型号未登记：`型号未登记，请联系管理员在型号配置页登记`
  - 多命中消歧：`该型号登记在多个项目，请带 projectId 消歧`
  - 指定项目不匹配：`该型号未登记在指定项目`
  - 他人/NULL 条目：`定制条目不存在`（404 同形，防枚举，与台账 `requireEntry` 同文案）
  - 停用 409 复用既有：`项目已停用，无法维护定制台账；请先恢复`
  - 三元组 409 复用既有：`相同定制号、型号、日期的条目已存在`
- 迁移编号固定 `1760000000017`（紧接 `CustomizationLedger1760000000016`，`data-source.ts` 数组尾部追加）；down 双向可逆。
- **角色扩档零迁移**：`users.role VARCHAR(16)` 无 CHECK（InitFoundation 实证），只改类型与校验，**不改 RolesGuard 判定逻辑**（`required.includes(user.role)` 一字不动）。
- **型号登记是 admin-only 且唯一入口在 `/customization-models` 配置页**；项目详情管理卡**不放**型号登记段（Design Doc §3 明确裁决，避免两处维护）。
- 审计复用 kind `'customization'`，detail 增加 `via: 'entry'`（create/update 均带，仅全局面写入；项目面不写 `via` 键）；`writeAudit` 位于 `packages/kb-core/src/audit.ts`，detail 键走白名单口径。
- `customizer` 不获得任何项目侧/管理侧能力：既有 `@Roles('admin','user')` / `@Roles('admin')` 端点对 customizer 403，`ProjectAccessGuard` 路由（无 `@Roles` 的登录可读控制器）对 customizer 404 同形——**零白名单、不改任何既有端点**，但用单测钉住（Task 6）。
- 录入面 **MUST NOT** 提供修订关联（增删 revision）、CSV 导入、全局浏览（Design Doc 决策 5）。
- 型号归一规则（与台账 models 同款，Design Doc §3）：逐项 trim、去空、去重、**排序**、每项 ≤64 字符；上限 **50 项**（与台账条目 20 项不同，走参数）；**空数组=清空登记**（合法提交，区别于台账条目的"至少 1 项"）。
- 无新增 `KB_*` 变量；compose 白名单不动。
- `products/` 数据区只读原则不变：本 change 不触碰工作副本。
- 本机跑验证命令需前置 nvm node v24.18.0 PATH（系统 node v18 会 `node:sqlite` 崩；api dev 另需 `KB_API_PORT=3120`）。
- 每条提交信息末尾附：`Co-Authored-By: Claude Code <noreply@anthropic.com>`（下文 commit 步骤用两个 `-m` 实现，正文示例如 `git commit -m "feat: ..." -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"`）。
- 基准 `base-ref: 94972ada45f6263efb0c601a540d22e7ed143f84`（上一 change 归档提交）；本文引用的行号与符号均按该基准核对过。

---

## 第 1 组：数据层与共享

### Task 1: 迁移 1760000000017 + entity 列同步

**Files:**
- Create: `packages/db/src/migrations/1760000000017-CustomizationEntry.ts`
- Modify: `packages/db/src/data-source.ts`（import 段 + migrations 数组尾部）
- Modify: `packages/db/src/entities/project.entity.ts`（`ProjectEntity` 加 `models` 列）
- Modify: `packages/db/src/entities/customization.entity.ts`（`CustomizationEntity` 加 `createdBy` 列）

**Interfaces:**
- Consumes: 既有迁移模板 `packages/db/src/migrations/1760000000016-CustomizationLedger.ts`（class 命名 `<Name><Timestamp> implements MigrationInterface`、up/down 原生 SQL、头注释块）；entity 风格 = 元数据锚点（service 走原生 SQL）。
- Produces: `projects.models TEXT[] NOT NULL DEFAULT '{}'`、`customizations.created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL` 两列；迁移类 `CustomizationEntry1760000000017`；`ProjectEntity.models: string[]`、`CustomizationEntity.createdBy: number | null`。Task 3（models 读写）、Task 4/5（created_by 写入）依赖。

- **Step 1.1: 写迁移**

```ts
import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 定制录入员（customization-entry）：
 *  - projects.models：管理员登记的设备型号清单（空数组 = 未登记，该项目型号不出现在录入页下拉）；
 *  - customizations.created_by：全局面（/customizations）创建时写入的录入员 id；NULL = 项目侧维护的
 *    存量或项目侧新建条目（两套写面正交：全局面只碰自己的，项目面碰全部）。
 *    ON DELETE SET NULL：删号不掉条目，条目降级为项目侧维护（design §2）。 */
export class CustomizationEntry1760000000017 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects ADD COLUMN models TEXT[] NOT NULL DEFAULT '{}'`);
    await q.query(`ALTER TABLE customizations ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE customizations DROP COLUMN IF EXISTS created_by`);
    await q.query(`ALTER TABLE projects DROP COLUMN IF EXISTS models`);
  }
}
```

- **Step 1.2: 注册迁移**

`data-source.ts`：import 段尾部（`CustomizationLedger1760000000016` 之后）加

```ts
import { CustomizationEntry1760000000017 } from './migrations/1760000000017-CustomizationEntry';
```

migrations 数组尾部追加 `CustomizationEntry1760000000017`（该数组在 `data-source.ts:21`，单行数组，直接在末尾补元素）。

- **Step 1.3: entity 两列**

`project.entity.ts`（`ProjectEntity`，加在 `disabledAt` 列附近，与迁移同语义注释）：

```ts
// —— customization-entry：登记的设备型号清单；空数组=未登记（该项目型号不出现在录入页下拉）。
//     登记入口只有「型号配置」页（/customization-models，admin-only），项目详情卡不放型号段。
@Column({ type: 'text', array: true, default: '{}' }) models!: string[];
```

`customization.entity.ts`（`CustomizationEntity`，加在 `docLinks` 与 `createdAt` 之间）：

```ts
// —— customization-entry：创建者（全局面 /customizations 写入）；NULL=项目侧维护（存量或项目侧新建）。
//     删号不掉条目（ON DELETE SET NULL，条目降级为项目侧维护）。
@Column({ name: 'created_by', type: 'int', nullable: true }) createdBy!: number | null;
```

说明：`user.entity.ts` 的 role 列类型已用 `UserRole`（@kb/shared 单一事实源），Task 2 扩 `USER_ROLES` 后 entity **零改动**自动跟随；seed 只插 `admin`（`apps/api/src/bootstrap/seed.ts`），无需改。

- **Step 1.4: 迁移双向验证（dev 库）**

前置 nvm v24 PATH 与 `pnpm dev:pg`（PG 已起则跳过）。Run:

```bash
pnpm --filter @kb/db migration:revert   # 回滚 0017
pnpm migrate                            # 重新前滚 0017
```

Expected: 两条命令各成功一次（revert 报 "reverted" 0017、migrate 报 "executed" 0017）。psql 抽查（docker exec 进 pg，库见 .env）：

```sql
\d projects        -- 期望出现 models | text[] | not null | default '{}' ::text[]
\d customizations  -- 期望出现 created_by | integer | nullable，外键 users(id) ON DELETE SET NULL
```

（完整双向复核与外键行为验证归 Task 12 汇总，本步只确认迁移可跑。）

- **Step 1.5: 构建冒烟 + 提交**

Run: `pnpm build`
Expected: 全仓通过（entity/迁移进编译）。

```bash
git add packages/db/src/migrations/1760000000017-CustomizationEntry.ts packages/db/src/data-source.ts packages/db/src/entities/project.entity.ts packages/db/src/entities/customization.entity.ts
git commit -m "feat(db): 迁移 1760000000017——projects.models 设备型号登记 + customizations.created_by 归属" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2: 角色扩档同步落点清单（零迁移，design §1 全表）

**Files:**
- Modify: `packages/shared/src/constants.ts:23`（`USER_ROLES`）
- Modify: `apps/api/src/auth/roles.decorator.ts:4`（参数类型）
- Modify: `apps/api/src/auth/roles.guard.ts:16`（元数据类型标注）
- Modify: `apps/api/src/auth/sessions.guard.ts:11`（`SessionUser.role`）
- Modify: `apps/api/src/auth/auth.service.ts`（verify/me 共 3 处 role 类型标注）
- Modify: `packages/kb-core/src/project-access.ts:10`（`Viewer.role`）
- Modify: `apps/api/src/users/users.validation.ts:31-35`（`assertRole` 放行 customizer）
- Create: `apps/api/src/users/users.validation.spec.ts`

**Interfaces:**
- Consumes: 既有 `UserRole` 的全部引用点（`user.entity.ts`、`users.service.ts`、`reviews.controller.ts` 等 10 处 caller—— widened 后自动跟随，无需逐点改）。
- Produces: `UserRole = 'admin' | 'user' | 'customizer'`；`Roles(...roles: UserRole[])`；`assertRole` 接受三档。Task 5（`@Roles('admin','customizer')`）、Task 6（隔离矩阵）、Task 10（web 角色下拉）依赖。

- **Step 2.1: 写失败测试**

`apps/api/src/users/users.validation.spec.ts`（新文件；`users.picker.spec.ts` 同目录先例）：

```ts
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertRole } from './users.validation';

describe('assertRole（角色三档）', () => {
  it('缺省回 user；三档全放行', () => {
    expect(assertRole(undefined)).toBe('user');
    expect(assertRole('admin')).toBe('admin');
    expect(assertRole('user')).toBe('user');
    expect(assertRole('customizer')).toBe('customizer');
  });
  it('未知角色 400', () => {
    expect(() => assertRole('root')).toThrow(BadRequestException);
    expect(() => assertRole('root')).toThrow(/role 仅支持/);
  });
});
```

- **Step 2.2: 跑测试确认失败**

Run: `pnpm test:unit -- users.validation`
Expected: FAIL——`assertRole('customizer')` 抛 400 "role 仅支持 'admin' 或 'user'"。

- **Step 2.3: 逐点扩档（design §1 落点表，7 处）**

```ts
// 1) packages/shared/src/constants.ts（单一事实源，UserRole 随之变宽）
export const USER_ROLES = ['admin', 'user', 'customizer'] as const;
export type UserRole = (typeof USER_ROLES)[number];

// 2) apps/api/src/auth/roles.decorator.ts（参数放宽为 UserRole；守卫逻辑不变）
import type { UserRole } from '@kb/shared';
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

// 3) apps/api/src/auth/roles.guard.ts（仅类型标注；required.includes(user.role) 一字不动）
const required = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);

// 4) apps/api/src/auth/sessions.guard.ts
import type { UserRole } from '@kb/shared';
export interface SessionUser { id: number; username: string; role: UserRole }

// 5) apps/api/src/auth/auth.service.ts（verify 与 me 的返回类型、行类型共 3 处 'admin' | 'user' → UserRole）
async verify(...): Promise<{ id: number; username: string; role: UserRole }> { ... }
async me(...): Promise<{ id: number; username: string; role: UserRole }> { ... }

// 6) packages/kb-core/src/project-access.ts
import type { UserRole } from '@kb/shared';
export interface Viewer { id: number; role: UserRole }

// 7) apps/api/src/users/users.validation.ts
import { USER_ROLES, ... } from '@kb/shared';
export function assertRole(value: unknown): UserRole {
  if (value === undefined) return 'user';   // 缺省 user
  if (!USER_ROLES.includes(value as UserRole)) {
    throw new BadRequestException("role 仅支持 'admin' / 'user' / 'customizer'");
  }
  return value as UserRole;
}
```

- **Step 2.4: 跑测试与类型检查**

Run: `pnpm test:unit -- users.validation` → Expected: PASS（2 用例）。
Run: `pnpm build` → Expected: 全仓通过。若个别调用点因类型变宽出现穷尽性报错（如 `Record<'admin'|'user', ...>` 字面量索引），按最小改动补 'customizer' 分支，**不改判定语义**。

- **Step 2.5: 提交**

```bash
git add packages/shared/src/constants.ts apps/api/src/auth/roles.decorator.ts apps/api/src/auth/roles.guard.ts apps/api/src/auth/sessions.guard.ts apps/api/src/auth/auth.service.ts packages/kb-core/src/project-access.ts apps/api/src/users/users.validation.ts apps/api/src/users/users.validation.spec.ts
git commit -m "feat(auth): users.role 扩档第三档 customizer（零迁移，类型与校验同步落点清单）" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 2 组：API

### Task 3: projects.models 登记（PATCH 扩字段 + INFRA_FIELDS + 归一复用 + DTO 回显）

**Files:**
- Modify: `apps/api/src/projects/dto.ts`（`UpdateProjectDto` 加 `models`；按需补 `IsArray`/`ArrayMaxSize` import）
- Modify: `apps/api/src/projects/projects.service.ts`（`INFRA_FIELDS` 加 `'models'`；update 加 models 分支）
- Modify: `apps/api/src/customizations/customizations.service.ts`（`normalizeModels` 加 `maxItems` 参数并 export）
- Modify: `packages/shared/src/dto.ts`（`ProjectViewDto` 加 `models: string[]`）
- Modify: `apps/api/src/projects/projects.view.ts`（`toProjectView` 回显）
- Modify: `apps/api/src/projects/projects.service.ts`（`toViewRow` 补 snake→camel 映射）
- Test: Create `apps/api/src/projects/projects-models.spec.ts`

**Interfaces:**
- Consumes: 既有 `UpdateProjectDto` + service.update 的 `push(v, col)` 模式与 INFRA_FIELDS 前置闸（`projects.service.ts:228`）；台账归一函数 `normalizeModels`（现 module 私有，本任务 export）。
- Produces: `UpdateProjectDto.models?: string[]`；`INFRA_FIELDS` 含 `'models'`（非 admin 提交含 models → 403 整体拒绝、零查库）；`export function normalizeModels(raw: unknown, at: string, maxItems?: number): string[]`（默认 `MAX_MODELS`=20，行为对台账路径零变化）；`ProjectViewDto.models: string[]`（admin 列表/详情回显；Task 9 型号配置页与 GET /customizations/models 的数据基础）。

- **Step 3.1: 写失败测试**

`apps/api/src/projects/projects-models.spec.ts`（复用 `projects-delegation.spec.ts` / `projects-config.spec.ts` 的 fake DataSource + makeService 夹具形态；若两文件有共享 helper 直接 import，否则按下述内联）：

```ts
import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { ProjectsService } from './projects.service';

/** 归一后模型登记的三个断言面：403 零查库 / 归一落库 / 上限拒绝（fake ds 记录全部 query） */
function makeService(rows: Record<string, unknown>[] = []) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (/^UPDATE projects/.test(sql)) return [{ id: 1 }];
      if (/FROM projects p JOIN products pr/.test(sql)) return rows;
      if (/^SELECT default_reviewer_ids|^SELECT disabled_at/.test(sql)) return [{}];
      return [];
    }),
  } as unknown as DataSource;
  return { svc: new ProjectsService(ds), calls };
}

const ADMIN = { id: 1, username: 'admin', role: 'admin' } as const;
const MANAGER = { id: 2, username: 'mgr', role: 'user' } as const;

describe('PATCH /admin/projects/:id 的 models 字段（型号登记）', () => {
  it('非 admin 提交 models → 403 且零查库（INFRA_FIELDS 前置闸）', async () => {
    const { svc, calls } = makeService();
    await expect(svc.update(1, { models: ['f9164-v200'] } as never, MANAGER as never))
      .rejects.toThrow(HttpException);
    expect(calls.length).toBe(0);   // 先于任何 SET 构造与查库
  });

  it('admin 归一落库：trim/去空/去重/排序', async () => {
    const { svc, calls } = makeService();
    await svc.update(1, { models: [' f9164-v200 ', 'NVR120', 'f9164-v200', ''] } as never, ADMIN as never);
    const update = calls.find((c) => c.sql.startsWith('UPDATE projects'));
    expect(update?.params[0]).toEqual(['NVR120', 'f9164-v200']);
    expect(update?.sql).toContain('models=');
  });

  it('空数组=清空登记（合法，落 []）；超 50 项 400；单项超 64 字符 400', async () => {
    const { svc, calls } = makeService();
    await svc.update(1, { models: [] } as never, ADMIN as never);
    expect(calls.find((c) => c.sql.startsWith('UPDATE projects'))?.params[0]).toEqual([]);
    await expect(svc.update(1, { models: Array.from({ length: 51 }, (_, i) => `m${i}`) } as never, ADMIN as never))
      .rejects.toThrow(/最多 50 项/);
    await expect(svc.update(1, { models: ['x'.repeat(65)] } as never, ADMIN as never))
      .rejects.toThrow(/64 字符/);
  });
});
```

（若 `ProjectsService` 构造函数不止 DataSource 一个参数，按 projects-config.spec 的真实构造方式调整 makeService——以能实例化并调用 `update` 为准；断言不变。）

- **Step 3.2: 跑测试确认失败**

Run: `pnpm test:unit -- projects-models`
Expected: FAIL——`dto.models` 属性不存在（TS 报错）或归一分支缺失导致 UPDATE 参数与期望不符。

- **Step 3.3: 实现（四处改动）**

```ts
// 1) customizations.service.ts：normalizeModels 参数化并 export（其余逻辑逐字不变，仅 MAX_MODELS → maxItems）
export function normalizeModels(raw: unknown, at: string, maxItems: number = MAX_MODELS): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new BadRequestException(`${at}：型号不能为空（至少 1 项）`);
  if (raw.length > maxItems) throw new BadRequestException(`${at}：型号最多 ${maxItems} 项`);
  // ……中段逐字保留（trim/去空/≤64/去重/排序）……
}

// 2) projects.service.ts
import { normalizeModels } from '../customizations/customizations.service';
export const INFRA_FIELDS = ['name', 'svnUrl', 'credentials', 'hookToken', 'disabled', 'disabledReason', 'models'] as const;
// update() 内、hookToken 分支之后追加（project-disable 的裸表达式分支之前之后皆可，注意它不 push 参数的注释）：
// —— customization-entry：设备型号登记（admin-only；INFRA_FIELDS 前置闸已拦非 admin）——
// 空数组 = 清空登记（回到「未登记」，型号不再出现在录入页下拉）；非空走台账同款归一（≤50 项）
if (dto.models !== undefined) {
  push(dto.models.length === 0 ? [] : normalizeModels(dto.models, '项目型号', 50), 'models');
}

// 3) packages/shared/src/dto.ts：ProjectViewDto 末尾（disabledAt 之后）
/** 已登记的设备型号（customization-entry；空数组=未登记）。型号配置页与录入页下拉的数据源。 */
models: string[];

// 4) projects.view.ts：toProjectView 返回对象末尾加 models: p.models ?? []；
//    projects.service.ts toViewRow 的 p 字面量（disabledAt 行附近）加 models: (r.models ?? []) as string[],
```

`dto.ts`（projects）`UpdateProjectDto` 加：

```ts
/** 设备型号登记（customization-entry）：admin-only（INFRA_FIELDS）；归一（trim/去空/去重/排序）在 service */
@IsOptional() @IsArray({ message: 'models 必须是数组' }) @ArrayMaxSize(50, { message: '型号最多 50 项' })
@IsString({ each: true, message: '型号每项必须是字符串' }) models?: string[];
```

- **Step 3.4: 跑测试确认通过**

Run: `pnpm test:unit -- projects-models` → Expected: PASS（3 用例）。
Run: `pnpm test:unit -- customizations` → Expected: 既有 23 用例仍全绿（normalizeModels 参数化零行为变化）。
Run: `pnpm build` → Expected: 通过（ProjectViewDto 新字段强制各构造点补齐）。

- **Step 3.5: 提交**

```bash
git add apps/api/src/projects/dto.ts apps/api/src/projects/projects.service.ts apps/api/src/projects/projects.view.ts apps/api/src/projects/projects-models.spec.ts apps/api/src/customizations/customizations.service.ts packages/shared/src/dto.ts
git commit -m "feat(projects): PATCH /admin/projects/:id 支持 models 设备型号登记（INFRA_FIELDS + 台账同款归一 + 回显）" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4: customizations.service 扩展——createAs / update 带 via / insertEntry 写 created_by / groupViews 导出

**Files:**
- Modify: `apps/api/src/customizations/customizations.service.ts`
- Modify: `apps/api/src/customizations/customizations.module.ts`（`exports: [CustomizationsService]`，供 Task 5 跨模块注入）
- Test: `apps/api/src/customizations/customizations.service.spec.ts`（追加用例）

**Interfaces:**
- Consumes: 既有 `create`/`update`/`insertEntry`/`writeAudit` 流程（本任务做**委托式重构**，项目侧行为零变化）。
- Produces（Task 5 的全部依赖）:

```ts
async createAs(projectId: number, body: unknown, actor: SessionUser): Promise<CustomizationView>
//   = create 同流程 + INSERT 写 created_by=actor.id + 审计 detail 加 via:'entry'
async update(projectId: number, cid: number, body: unknown, actor: SessionUser, via?: 'entry'): Promise<CustomizationView>
//   = 既有 update + 审计 detail 在 via 提供时加 via:'entry'（停用 409 / 三元组 409 / 归一全部复用）
export function groupCustomizationViews(entries: EntryDbRow[], revs: RevDbRow[]): CustomizationView[]
export type { EntryDbRow, RevDbRow }   //（module 私有类型随函数一并导出，Task 5 mine 复用分组逻辑）
```

- **Step 4.1: 写失败测试**

`customizations.service.spec.ts` 追加（沿用该文件既有 fake DataSource 路由方式——INSERT 断言参数序号、审计断言 detail JSON）：

```ts
it('createAs：INSERT 带 created_by=actor.id，审计 detail 带 via:entry', async () => {
  const { svc, ds } = makeSvc();   // 既有夹具：能跑通 create 全流程的 fake
  await svc.createAs(1, { customId: 'C-1', models: ['V8'], customDate: '2024-03-09' }, ACTOR);
  const insert = queriesOf(ds).find((q) => q.sql.startsWith('INSERT INTO customizations'));
  expect(insert?.params.at(-1)).toBe(ACTOR.id);                 // $14 = created_by
  const audit = queriesOf(ds).find((q) => q.sql.includes('sync_events'));
  expect(JSON.parse(String(audit?.params.find((p) => String(p).includes('"action":"create"'))))).toMatchObject({ via: 'entry' });
});

it('create（项目侧）：created_by 保持 NULL 且审计 detail 无 via 键', async () => {
  const { svc, ds } = makeSvc();
  await svc.create(1, { customId: 'C-2', models: ['V8'], customDate: '2024-03-09' }, ACTOR);
  const insert = queriesOf(ds).find((q) => q.sql.startsWith('INSERT INTO customizations'));
  expect(insert?.params.at(-1)).toBeNull();
  const auditDetail = String(queriesOf(ds).find((q) => q.sql.includes('sync_events'))?.params.find((p) => String(p).includes('"action":"create"')));
  expect(auditDetail).not.toContain('"via"');
});

it('update 带 via 参数：审计 detail 带 via:entry；不带则无 via 键', async () => {
  const { svc, ds } = makeSvc();
  await svc.update(1, 5, { customId: 'C-3', models: ['V8'], customDate: '2024-03-09', summary: 's' }, ACTOR, 'entry');
  // 断言 update 审计 detail 含 via:entry（同上解析方式）；再跑一次不带 via 的 update 断言无 "via" 键
});
```

（`queriesOf`/`makeSvc`/`ACTOR` 以既有 spec 的真实夹具名为准；若既有用例对 create/update 的审计 detail 做了**逐键白名单断言**，同步在期望键集中加 `via`（仅 entry 面出现的场景断言含、项目面断言不含）。）

- **Step 4.2: 跑测试确认失败**

Run: `pnpm test:unit -- customizations`
Expected: FAIL——`svc.createAs is not a function`。

- **Step 4.3: 实现（委托式重构，四处）**

```ts
// 1) create 拆出 doCreate；新增 createAs（design §4）
async create(projectId: number, body: unknown, actor: SessionUser): Promise<CustomizationView> {
  return this.doCreate(projectId, body, actor, { createdBy: null });
}

/** customization-entry：全局面创建——写 created_by，审计 detail 标 via:'entry'（design §4） */
async createAs(projectId: number, body: unknown, actor: SessionUser): Promise<CustomizationView> {
  return this.doCreate(projectId, body, actor, { createdBy: actor.id, via: 'entry' });
}

private async doCreate(projectId: number, body: unknown, actor: SessionUser, opts: { createdBy: number | null; via?: 'entry' }): Promise<CustomizationView> {
  // 原 create 函数体逐字迁入，仅两处差异：
  //   insertEntry(mgr, projectId, p, opts.createdBy)
  //   writeAudit detail 加 ...(opts.via ? { via: opts.via } : {})   // 展开在 action 之后、actor 之前
}

// 2) update 加可选尾参 via（既有函数体不动，仅审计 detail 加展开）
async update(projectId: number, cid: number, body: unknown, actor: SessionUser, via?: 'entry'): Promise<CustomizationView> {
  // ……writeAudit(mgr, projectId, 'customization', 'ok', {
  //      action: 'update', ...(via ? { via } : {}), actor: actorBrief(actor), customId: p.customId, changed,
  //    });
}

// 3) insertEntry 加第 4 参（默认 null，既有 importRows 调用点零改动）
private async insertEntry(mgr: { query: DataSource['query'] }, projectId: number, p: EntryPayload, createdBy: number | null = null): Promise<unknown> {
  return mgr.query(
    `INSERT INTO customizations (project_id, custom_id, models, custom_date, summary, category, customer,
     status, release_confirm_by, release_publish_by, release_firmware, release_date, doc_links, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [projectId, p.customId, p.models, p.customDate, p.summary, p.category, p.customer, p.status,
     p.releaseConfirmBy, p.releasePublishBy, p.releaseFirmware, p.releaseDate, JSON.stringify(p.docLinks), createdBy],
  );
}

// 4) 私有方法 groupViews → module 级导出函数（service 内调用点改为 groupCustomizationViews；行类型 EntryDbRow/RevDbRow 一并 export type）
export function groupCustomizationViews(entries: EntryDbRow[], revs: RevDbRow[]): CustomizationView[] { /* 原 groupViews 函数体逐字迁入 */ }
```

`customizations.module.ts`：

```ts
@Module({
  imports: [DbModule],
  controllers: [CustomizationsController],
  providers: [CustomizationsService],
  exports: [CustomizationsService],   // customization-entry 模块跨模块注入（design 决策 4：委托而非复制）
})
```

- **Step 4.4: 跑测试确认通过**

Run: `pnpm test:unit -- customizations` → Expected: PASS（既有 23 + 新增 3）。
Run: `pnpm build` → Expected: 通过。

- **Step 4.5: 提交**

```bash
git add apps/api/src/customizations/customizations.service.ts apps/api/src/customizations/customizations.module.ts apps/api/src/customizations/customizations.service.spec.ts
git commit -m "feat(customizations): createAs 写 created_by 与审计 via:entry；groupViews 导出供录入面复用" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5: 顶层 /customizations 端点族（新模块四端点 + service spec）

**Files:**
- Create: `apps/api/src/customization-entry/dto.ts`
- Create: `apps/api/src/customization-entry/customization-entry.service.ts`
- Create: `apps/api/src/customization-entry/customization-entry.controller.ts`
- Create: `apps/api/src/customization-entry/customization-entry.module.ts`
- Modify: `apps/api/src/app.module.ts`（imports 追加 `CustomizationEntryModule`）
- Test: Create `apps/api/src/customization-entry/customization-entry.service.spec.ts`

**Interfaces:**
- Consumes: Task 4 的 `createAs`/`update(via)`/`groupCustomizationViews`/`EntryDbRow`；Task 1 的两列；`SessionUser`；`DbModule` 的 `DATA_SOURCE`。
- Produces（Task 7 的 web api.ts 按此对齐）:

```ts
export interface EntryModelOption { model: string; projectId: number; projectName: string }
export interface MyCustomizationView extends CustomizationView { projectId: number; projectName: string }

// GET  /customizations/models → EntryModelOption[]（跨项目聚合 · 排停用 · 按 型号+项目名 排序）
// POST /customizations        → MyCustomizationView（201；型号→项目解析，写 created_by）
// GET  /customizations/mine   → MyCustomizationView[]（created_by=自己，跨项目附项目名）
// PUT  /customizations/:cid   → MyCustomizationView（仅自己的条目；他人/NULL 404 同形）
```

- **Step 5.1: 写失败测试**

`customization-entry.service.spec.ts`（fake ds 按 SQL 路由 + fake ledger，参照 `customizations.service.spec.ts` 夹具形态）：

```ts
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { CustomizationEntryService } from './customization-entry.service';
import type { CustomizationsService } from '../customizations/customizations.service';

const ACTOR = { id: 7, username: 'op', role: 'customizer' } as const;

function makeSvc(projectRows: Array<{ id: number; name: string; slug: string; models: string[]; product_slug: string; disabled_at?: Date | null }> = [], ownRows: Array<{ id: number; project_id: number; project_name: string }> = []) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (/FROM projects p JOIN products pr/.test(sql)) return projectRows.filter((p) => !p.disabled_at && p.models.length > 0);
      if (/\$1 = ANY\(models\)/.test(sql)) return projectRows.filter((p) => p.models.includes(params[0]));
      if (/c\.created_by = \$1/.test(sql)) return [];
      if (/c\.id = \$1 AND c\.created_by = \$2/.test(sql)) return ownRows;
      if (/FROM customizations c JOIN projects p/.test(sql)) return [];
      if (/customization_revisions/.test(sql)) return [];
      return [];
    }),
  } as unknown as DataSource;
  const ledger = {
    createAs: vi.fn(async () => ({ id: 11, revisions: [], docLinks: [] })),
    update: vi.fn(async () => ({ id: 11, revisions: [], docLinks: [] })),
  } as unknown as CustomizationsService;
  return { svc: new CustomizationEntryService(ds, ledger), ledger, calls };
}

const PROJECTS = [
  { id: 1, name: 'FGV100 视频监控', slug: 'fgv100', models: ['f9164-v200', 'NVR120'], product_slug: 'surveillance' },
  { id: 2, name: 'fg100 平台', slug: 'fg100', models: ['f9164-v200'], product_slug: 'surveillance' },
  { id: 3, name: '已停用项目', slug: 'off', models: ['X1'], product_slug: 'surveillance', disabled_at: new Date() },
];

describe('GET models（下拉聚合）', () => {
  it('跨项目聚合、排停用、同名带项目名、按型号+项目名排序', async () => {
    const { svc } = makeSvc(PROJECTS);
    const out = await svc.listModels();
    expect(out).toEqual([
      { model: 'NVR120', projectId: 1, projectName: 'FGV100 视频监控' },
      { model: 'f9164-v200', projectId: 1, projectName: 'FGV100 视频监控' },
      { model: 'f9164-v200', projectId: 2, projectName: 'fg100 平台' },
    ]);   // 停用项目的 X1 不出现；'NVR120' < 'f9164-v200'（ASCII 大写在前）
  });
});

describe('POST /customizations（型号→项目解析）', () => {
  const body = { customId: 'C-9', model: 'f9164-v200', customDate: '2026-10-26' };

  it('未登记 400', async () => {
    const { svc } = makeSvc(PROJECTS);
    await expect(svc.create({ ...body, model: 'Y-不存在' }, ACTOR)).rejects.toThrow(/型号未登记/);
  });
  it('多命中未带 projectId 400', async () => {
    const { svc } = makeSvc(PROJECTS);
    await expect(svc.create(body, ACTOR)).rejects.toThrow(/多个项目/);
  });
  it('多命中带 projectId → 委托 createAs（models=[model]、解析出的 projectId）并附项目名', async () => {
    const { svc, ledger } = makeSvc(PROJECTS);
    const out = await svc.create({ ...body, projectId: 1 }, ACTOR);
    expect(ledger.createAs).toHaveBeenCalledWith(1, { customId: 'C-9', customDate: '2026-10-26', models: ['f9164-v200'] }, ACTOR);
    expect(out).toMatchObject({ projectId: 1, projectName: 'FGV100 视频监控' });
  });
  it('带 projectId 但型号不属该项目 400', async () => {
    const { svc } = makeSvc(PROJECTS);
    await expect(svc.create({ ...body, projectId: 2, model: 'NVR120' }, ACTOR)).rejects.toThrow(/未登记在指定项目/);
  });
  it('命中停用项目 → 透传 createAs（由其 assertWritable 报 409）', async () => {
    const { svc, ledger } = makeSvc([{ ...PROJECTS[0], models: ['X1'], disabled_at: new Date() }]);
    await svc.create({ ...body, model: 'X1' }, ACTOR).catch(() => undefined);
    expect(ledger.createAs).toHaveBeenCalled();   // 409 由台账 service 的停用闸给出，解析层不重复判
  });
});

describe('mine / updateOwn', () => {
  it('mine 仅查 created_by=当前用户（SQL 参数断言）', async () => {
    const { svc, calls } = makeSvc(PROJECTS);
    await svc.mine(ACTOR);
    const q = calls.find((c) => /c\.created_by = \$1/.test(c.sql));
    expect(q?.params).toEqual([ACTOR.id]);
  });
  it('updateOwn：他人/NULL/不存在 → 404 同形「定制条目不存在」', async () => {
    const { svc } = makeSvc(PROJECTS, []);
    await expect(svc.updateOwn(99, {}, ACTOR)).rejects.toThrow(NotFoundException);
    await expect(svc.updateOwn(99, {}, ACTOR)).rejects.toThrow('定制条目不存在');
  });
  it('updateOwn：自己的条目 → 委托 ledger.update(..., "entry")', async () => {
    const { svc, ledger } = makeSvc(PROJECTS, [{ id: 11, project_id: 1, project_name: 'FGV100 视频监控' }]);
    await svc.updateOwn(11, { customId: 'C-9', model: 'f9164-v200', customDate: '2026-10-26', summary: 'x' }, ACTOR);
    expect(ledger.update).toHaveBeenCalledWith(1, 11,
      expect.objectContaining({ models: ['f9164-v200'] }), ACTOR, 'entry');
  });
});
```

- **Step 5.2: 跑测试确认失败**

Run: `pnpm test:unit -- customization-entry`
Expected: FAIL——模块/服务文件不存在，解析错误。

- **Step 5.3: 实现（四件套 + 注册）**

`dto.ts`：

```ts
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

/** 录入面 DTO：型号是**单个字符串**（录入员认知里没有"项目"，型号经登记解析到项目）；
 *  其余字段与 CreateCustomizationDto 同名同规则，字段级校验与归一全部在台账 service 收口（design 决策 4）。 */
export class CreateEntryCustomizationDto {
  @IsString({ message: '定制号必须是字符串' }) @MinLength(1, { message: '定制号不能为空' }) @MaxLength(64) customId!: string;
  @IsString({ message: '型号必须是字符串' }) @MinLength(1, { message: '型号不能为空' }) @MaxLength(64, { message: '型号长度不能超过 64 字符' }) model!: string;
  @IsString({ message: '定制日期必须是字符串' }) customDate!: string;
  /** 同名型号登记在多个项目时必填（消歧） */
  @IsOptional() @IsInt() @Min(1) projectId?: number;

  @IsOptional() @IsString() @MaxLength(2000) summary?: string;
  @IsOptional() @IsString() @MaxLength(64) category?: string;
  @IsOptional() @IsString() @MaxLength(128) customer?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() @MaxLength(64) releaseConfirmBy?: string;
  @IsOptional() @IsString() @MaxLength(64) releasePublishBy?: string;
  @IsOptional() @IsString() @MaxLength(128) releaseFirmware?: string;
  @IsOptional() @IsString() releaseDate?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(50) docLinks?: unknown[];
}

export class UpdateEntryCustomizationDto extends CreateEntryCustomizationDto {}
```

`customization-entry.service.ts`（完整骨架，SQL 逐字可用）：

```ts
import { BadRequestException, Injectable, Inject, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { SessionUser } from '../auth/sessions.guard';
import {
  CustomizationsService, groupCustomizationViews, type CustomizationView, type EntryDbRow,
} from '../customizations/customizations.service';

export interface EntryModelOption { model: string; projectId: number; projectName: string }
export interface MyCustomizationView extends CustomizationView { projectId: number; projectName: string }

@Injectable()
export class CustomizationEntryService {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly ledger: CustomizationsService,
  ) {}

  /** 下拉数据：跨项目聚合 · 排停用 · 同名型号多行（带项目名消歧）· 按型号+项目名排序（design §4） */
  async listModels(): Promise<EntryModelOption[]> {
    const rows = (await this.ds.query(
      `SELECT p.id, p.name, p.slug, p.models, pr.slug AS product_slug
       FROM projects p JOIN products pr ON pr.id = p.product_id
       WHERE p.disabled_at IS NULL AND p.models <> '{}'`,
    )) as Array<{ id: number; name: string; slug: string; models: string[]; product_slug: string }>;
    return rows
      .flatMap((p) => p.models.map((model) => ({ model, projectId: p.id, projectName: p.name })))
      .sort((a, b) => a.model.localeCompare(b.model) || a.projectName.localeCompare(b.projectName));
  }

  /** 创建：型号→项目解析，然后全部委托台账 createAs（归一/三元组 409/停用 409/审计 via:entry 都在台账侧）。
   *  解析查询**不排停用**（delta spec「命中项目停用 → 409」）：停用命中原样交给 createAs 的 assertWritable 报 409。 */
  async create(body: unknown, actor: SessionUser): Promise<MyCustomizationView> {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('定制条目必须是对象');
    const r = body as Record<string, unknown>;
    const model = typeof r.model === 'string' ? r.model.trim() : '';
    if (!model) throw new BadRequestException('型号不能为空');
    const wanted = r.projectId === undefined || r.projectId === null ? null : Number(r.projectId);

    const hits = (await this.ds.query(
      `SELECT id, name FROM projects WHERE $1 = ANY(models)`,
      [model],
    )) as Array<{ id: number; name: string }>;
    if (hits.length === 0) throw new BadRequestException('型号未登记，请联系管理员在型号配置页登记');
    let target = hits[0];
    if (hits.length > 1 || wanted !== null) {
      if (wanted === null) throw new BadRequestException('该型号登记在多个项目，请带 projectId 消歧');
      const hit = hits.find((h) => h.id === wanted);
      if (!hit) throw new BadRequestException('该型号未登记在指定项目');
      target = hit;
    }
    const { model: _m, projectId: _p, ...rest } = r;
    const view = await this.ledger.createAs(target.id, { ...rest, models: [model] }, actor);
    return { ...view, projectId: target.id, projectName: target.name };
  }

  /** 我的条目：created_by=自己，跨项目附项目名（admin 用全局面同样只看自己创建的——design 决策 3） */
  async mine(actor: SessionUser): Promise<MyCustomizationView[]> {
    const entries = (await this.ds.query(
      `SELECT c.id, c.project_id, p.name AS project_name, c.custom_id, c.models,
              to_char(c.custom_date,'YYYY-MM-DD') AS custom_date, c.summary, c.category, c.customer, c.status,
              c.release_confirm_by, c.release_publish_by, c.release_firmware,
              to_char(c.release_date,'YYYY-MM-DD') AS release_date, c.doc_links, c.created_at, c.updated_at
       FROM customizations c JOIN projects p ON p.id = c.project_id
       WHERE c.created_by = $1 ORDER BY c.id DESC`,
      [actor.id],
    )) as Array<EntryDbRow & { project_name: string }>;
    if (entries.length === 0) return [];
    const revs = (await this.ds.query(
      `SELECT r.id, r.customization_id, r.revision, cm.author AS commit_author, cm.commit_date, cm.message AS commit_message
       FROM customization_revisions r LEFT JOIN commits cm ON cm.project_id = r.project_id AND cm.revision = r.revision
       WHERE r.customization_id = ANY($1) ORDER BY r.revision`,
      [entries.map((e) => e.id)],
    )) as Parameters<typeof groupCustomizationViews>[1];
    // 读面不闸停用（同项目侧 GET 口径）：停用项目的既有条目照回，编辑时由 update 的 assertWritable 报 409
    return entries.flatMap((e) => {
      const [view] = groupCustomizationViews([e], revs.filter((rv) => rv.customization_id === e.id));
      return view ? [{ ...view, projectId: e.project_id, projectName: e.project_name }] : [];
    });
  }

  /** 编辑边界：仅 created_by=自己的条目；他人/存量 NULL/不存在 → 404 同形（防枚举）。
   *  编辑不改 project_id；model 是全量字段之一（spec「复用全量字段与归一校验」）。 */
  async updateOwn(cid: number, body: unknown, actor: SessionUser): Promise<MyCustomizationView> {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('定制条目必须是对象');
    const r = body as Record<string, unknown>;
    const rows = (await this.ds.query(
      `SELECT c.id, c.project_id, p.name AS project_name
       FROM customizations c JOIN projects p ON p.id = c.project_id
       WHERE c.id = $1 AND c.created_by = $2`,
      [cid, actor.id],
    )) as Array<{ id: number; project_id: number; project_name: string }>;
    const own = rows[0];
    if (!own) throw new NotFoundException('定制条目不存在');
    const { model, projectId: _p, ...rest } = r;
    const payload = { ...rest, models: [model] };
    const view = await this.ledger.update(own.project_id, cid, payload, actor, 'entry');
    return { ...view, projectId: own.project_id, projectName: own.project_name };
  }
}
```

（注：`EntryDbRow` 若未在 Task 4 导出 `RevDbRow`，此处第二个泛参按 `groupCustomizationViews` 实际签名写；核心是**复用**分组函数，不复制。）

`customization-entry.controller.ts`：

```ts
import { Body, Controller, Get, Param, ParseIntPipe, Put, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { CustomizationEntryService, type EntryModelOption, type MyCustomizationView } from './customization-entry.service';
import { CreateEntryCustomizationDto, UpdateEntryCustomizationDto } from './dto';

/** 顶层 /customizations 端点族（customization-entry）：不挂 admin/projects、无 ProjectAccessGuard。
 *  类级 @Roles('admin','customizer')——admin 可代用，普通 user 403（delta spec「准入口径」）。
 *  静态段 models/mine 声明在前（同台账 import 路由先例；本控制器无 :cid 的 GET，纯习惯性保险）。 */
@Controller('customizations')
@Roles('admin', 'customizer')
export class CustomizationEntryController {
  constructor(private readonly svc: CustomizationEntryService) {}

  @Get('models')
  listModels(): Promise<EntryModelOption[]> { return this.svc.listModels(); }

  @Post()
  create(@Body() dto: CreateEntryCustomizationDto, @Req() req: Request): Promise<MyCustomizationView> {
    return this.svc.create(dto, req.user as SessionUser);
  }

  @Get('mine')
  mine(@Req() req: Request): Promise<MyCustomizationView[]> {
    return this.svc.mine(req.user as SessionUser);
  }

  @Put(':cid')
  updateOwn(
    @Param('cid', ParseIntPipe) cid: number,
    @Body() dto: UpdateEntryCustomizationDto,
    @Req() req: Request,
  ): Promise<MyCustomizationView> {
    return this.svc.updateOwn(cid, dto, req.user as SessionUser);
  }
}
```

`customization-entry.module.ts`：

```ts
import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { CustomizationsModule } from '../customizations/customizations.module';
import { CustomizationEntryController } from './customization-entry.controller';
import { CustomizationEntryService } from './customization-entry.service';

/** 定制录入员面：型号→项目解析 + 归属注入；条目写路径全部委托 CustomizationsService（design 决策 4）。 */
@Module({
  imports: [DbModule, CustomizationsModule],
  controllers: [CustomizationEntryController],
  providers: [CustomizationEntryService],
})
export class CustomizationEntryModule {}
```

`app.module.ts`：import `CustomizationEntryModule` 并在 imports 数组尾部追加（`CustomizationsModule` 之后）。

- **Step 5.4: 跑测试确认通过**

Run: `pnpm test:unit -- customization-entry` → Expected: PASS（9 用例）。
Run: `pnpm build` → Expected: 通过。

- **Step 5.5: 提交**

```bash
git add apps/api/src/customization-entry/ apps/api/src/app.module.ts
git commit -m "feat(api): 顶层 /customizations 端点族——models 下拉/创建(解析+created_by)/mine/编辑(404 同形)" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6: 角色隔离矩阵单测（钉住「customizer 拿不到任何既有能力」）

**Files:**
- Create: `apps/api/src/auth/role-isolation.spec.ts`

**Interfaces:**
- Consumes: Task 2 的三档 `UserRole`；既有 `RolesGuard`（不改）、`ROLES_KEY`、`ProjectAccessGuard`/`canAccess`。
- Produces: 隔离矩阵断言（tasks.md 第 2 组单测项「角色隔离」；tasks.md 第 5 组 curl E2E 的单元级前置）。

- **Step 6.1: 写测试（此任务纯测试，无实现代码——断言既有元数据与守卫行为）**

```ts
import 'reflect-metadata';
import { HttpException, HttpStatus } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { canAccess } from '@kb/kb-core';
import type { UserRole } from '@kb/shared';
import { ROLES_KEY } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import { CustomizationsController } from '../customizations/customizations.controller';
import { CustomizationEntryController } from '../customization-entry/customization-entry.controller';
import { ProjectsReadController } from '../projects/projects.read.controller';

function rolesOf(target: object, propertyKey?: string): UserRole[] | undefined {
  return propertyKey ? Reflect.getMetadata(ROLES_KEY, target, propertyKey) : Reflect.getMetadata(ROLES_KEY, target);
}

/** 直打 RolesGuard（守卫逻辑零改动的行为证明） */
function guardFor(required: UserRole[]): RolesGuard {
  const reflector = { getAllAndOverride: () => required } as unknown as Reflector;
  return new RolesGuard(reflector);
}
function ctxFor(role: UserRole): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => ({ user: { id: 1, username: 'x', role } }) }) } as unknown as ExecutionContext;
}

describe('角色隔离矩阵（customizer 零既有能力）', () => {
  it('customizer 调 @Roles(admin,user) 端点 → 403（如 /admin/projects/:id/customizations）', () => {
    expect(rolesOf(CustomizationsController.prototype, 'create')).toEqual(['admin', 'user']);
    expect(() => guardFor(['admin', 'user']).canActivate(ctxFor('customizer'))).toThrow(HttpException);
    try { guardFor(['admin', 'user']).canActivate(ctxFor('customizer')); } catch (e) {
      expect((e as HttpException).getStatus()).toBe(HttpStatus.FORBIDDEN);
    }
  });

  it('customizer 调 @Roles(admin) 端点 → 403（如 /admin/users、/admin/projects 写面）', () => {
    expect(() => guardFor(['admin']).canActivate(ctxFor('customizer'))).toThrow(HttpException);
  });

  it('/projects/:id（无 @Roles + ProjectAccessGuard）→ customizer 走 canAccess 白名单必空 → 404 同形', async () => {
    expect(rolesOf(ProjectsReadController)).toBeUndefined();   // 登录可读，无角色闸
    const ds = { query: vi.fn(async () => []) } as unknown as DataSource;   // 白名单空
    expect(await canAccess(ds, { id: 9, role: 'customizer' }, 1)).toBe(false);
    expect(await canAccess(ds, { id: 9, role: 'admin' }, 1)).toBe(true);   // admin 短路不查库
  });

  it('顶层 /customizations：类级 @Roles(admin,customizer)——user 403、customizer/admin 放行', () => {
    expect(rolesOf(CustomizationEntryController)).toEqual(['admin', 'customizer']);
    expect(() => guardFor(['admin', 'customizer']).canActivate(ctxFor('user'))).toThrow(HttpException);
    expect(guardFor(['admin', 'customizer']).canActivate(ctxFor('customizer'))).toBe(true);
  });
});
```

- **Step 6.2: 跑测试**

Run: `pnpm test:unit -- role-isolation`
Expected: PASS（4 用例）。若 FAIL，说明 Task 2/5 的元数据与预期不符——**修实现不修测试**（矩阵即规格）。

- **Step 6.3: 提交**

```bash
git add apps/api/src/auth/role-isolation.spec.ts
git commit -m "test(api): 角色隔离矩阵——customizer 对既有端点 403/404 同形、顶层面准入钉住" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 3 组：Web

### Task 7: api.ts 新端点函数与类型 + entry-view-model 纯函数

**Files:**
- Modify: `apps/web/src/api.ts`（文件尾部定制段之后追加；`ProjectView`（行 18）与 `UserAdminItem`（行 407-408）的 role/models 类型扩档）
- Create: `apps/web/src/views/entry-view-model.ts`
- Test: Create `apps/web/src/views/entry-view-model.spec.ts`

**Interfaces:**
- Consumes: Task 5 的四条 REST 路径与响应形状；Task 3 的 `PATCH models`；既有 `CustomizationView`/`CustomizationPayload` 类型与 `api.patch` 用法（`setProjectDisabled` 先例）。
- Produces（Task 8/9/10 全部依赖）:

```ts
// api.ts
export interface EntryModelOption { model: string; projectId: number; projectName: string }
export interface MyCustomizationView extends CustomizationView { projectId: number; projectName: string }
export interface EntryCustomizationPayload { customId: string; model: string; customDate: string; projectId?: number; /* …可空字段同 CustomizationPayload 子集 */ }
export function fetchEntryModels(): Promise<EntryModelOption[]>
export function createEntryCustomization(body: EntryCustomizationPayload): Promise<MyCustomizationView>
export function fetchMyCustomizations(): Promise<MyCustomizationView[]>
export function updateEntryCustomization(cid: number, body: EntryCustomizationPayload): Promise<MyCustomizationView>
export function updateProjectModels(projectId: number, models: string[]): Promise<ProjectView>
export function fetchAdminProjects(): Promise<ProjectView[]>
// ProjectView 加 models: string[]；UserAdminItem.role: UserRole
// entry-view-model.ts
export const ROLE_LABELS: Record<string, string>
export function roleLabel(role: string): string
export function canUseEntry(role: string): boolean
export function modelOptionLabel(o: { model: string; projectName: string }): string
export function filterMyEntries(items: MyCustomizationView[], q: string): MyCustomizationView[]
export function parseBulkModels(text: string): string[]
```

- **Step 7.1: 写失败测试**

`entry-view-model.spec.ts`：

```ts
import { describe, expect, it } from 'vitest';
import type { MyCustomizationView } from '../api';
import { canUseEntry, filterMyEntries, modelOptionLabel, parseBulkModels, roleLabel, ROLE_LABELS } from './entry-view-model';

describe('型号下拉 label（同名消歧）', () => {
  it('label = 型号（项目名）', () => {
    expect(modelOptionLabel({ model: 'f9164-v200', projectName: 'FGV100 视频监控' })).toBe('f9164-v200（FGV100 视频监控）');
  });
});

describe('角色可见性', () => {
  it('canUseEntry：仅 admin/customizer；roleLabel 三档+回退', () => {
    expect(canUseEntry('admin')).toBe(true);
    expect(canUseEntry('customizer')).toBe(true);
    expect(canUseEntry('user')).toBe(false);
    expect(canUseEntry('')).toBe(false);
    expect(ROLE_LABELS.customizer).toBe('定制录入员');
    expect(roleLabel('nobody')).toBe('用户');
  });
});

describe('我的条目筛选', () => {
  const mk = (over: Partial<MyCustomizationView>): MyCustomizationView =>
    ({ id: 1, customId: 'C-1', models: ['V8'], customDate: '2026-01-01', summary: null, category: null,
       customer: '客户甲', status: 'in_progress', releaseConfirmBy: null, releasePublishBy: null,
       releaseFirmware: null, releaseDate: null, docLinks: [], createdAt: '', updatedAt: '',
       revisions: [], projectId: 1, projectName: 'FGV100 视频监控', ...over });
  it('命中号/型号/客户名/摘要/项目名；空查询全回', () => {
    const items = [mk({}), mk({ customId: 'C-2', projectName: 'fg100 平台' })];
    expect(filterMyEntries(items, ' c-1 ')).toHaveLength(1);
    expect(filterMyEntries(items, 'fg100')).toHaveLength(1);
    expect(filterMyEntries(items, '客户甲')).toHaveLength(1);
    expect(filterMyEntries(items, '')).toHaveLength(2);
  });
});

describe('批量粘贴解析（型号配置页）', () => {
  it('按换行/中英文逗号分号拆分、trim、去空、去重', () => {
    expect(parseBulkModels('f9164-v200\nNVR120，f9164-v200； ;x')).toEqual(['f9164-v200', 'NVR120', 'x']);
    expect(parseBulkModels('  \n \r\n ')).toEqual([]);
  });
});
```

- **Step 7.2: 跑测试确认失败**

Run: `pnpm test:unit -- entry-view-model`
Expected: FAIL——模块不存在。

- **Step 7.3: 实现**

`entry-view-model.ts`：

```ts
import type { MyCustomizationView } from '../api';

/** 角色三档的中文名（侧栏身份标签与用户管理页共用；未知角色回退「用户」） */
export const ROLE_LABELS: Record<string, string> = { admin: '管理员', user: '用户', customizer: '定制录入员' };
export function roleLabel(role: string): string { return ROLE_LABELS[role] ?? '用户'; }

/** 录入页准入：仅 admin / customizer（菜单可见与路由守卫同一判定，单一来源） */
export function canUseEntry(role: string): boolean { return role === 'admin' || role === 'customizer'; }

/** 下拉 option label：型号（项目名）——同名型号天然消歧（design §5） */
export function modelOptionLabel(o: { model: string; projectName: string }): string {
  return `${o.model}（${o.projectName}）`;
}

/** 我的条目筛选：号/型号/客户名/摘要/项目名（大小写不敏感） */
export function filterMyEntries(items: MyCustomizationView[], q: string): MyCustomizationView[] {
  const key = q.trim().toLowerCase();
  if (!key) return items;
  return items.filter((e) =>
    [e.customId, e.models.join(' '), e.customer ?? '', e.summary ?? '', e.projectName]
      .join(' ').toLowerCase().includes(key));
}

/** 型号配置页批量粘贴：按换行/中英文逗号分号拆分 + trim + 去空 + 去重（保序；最终落库排序由服务端归一负责） */
export function parseBulkModels(text: string): string[] {
  return [...new Set(text.split(/[\n\r,，;；]+/).map((s) => s.trim()).filter(Boolean))];
}
```

`api.ts` 追加（定制台账段之后）：

```ts
// —— customization-entry：录入员面（顶层 /customizations 端点族，admin/customizer） ——
export interface EntryModelOption { model: string; projectId: number; projectName: string }
/** 我的条目：台账视图 + 所属项目（录入员认知里只有型号，项目名是系统解析出的展示项） */
export interface MyCustomizationView extends CustomizationView { projectId: number; projectName: string }
export interface EntryCustomizationPayload {
  customId: string; model: string; customDate: string; projectId?: number;
  summary?: string; category?: string; customer?: string; status?: string;
  releaseConfirmBy?: string; releasePublishBy?: string; releaseFirmware?: string;
  releaseDate?: string; docLinks?: Array<{ ref: string; note: string | null }>;
}

export function fetchEntryModels(): Promise<EntryModelOption[]> {
  return api.get<EntryModelOption[]>('/customizations/models').then((r) => r.data);
}
export function createEntryCustomization(body: EntryCustomizationPayload): Promise<MyCustomizationView> {
  return api.post<MyCustomizationView>('/customizations', body).then((r) => r.data);
}
export function fetchMyCustomizations(): Promise<MyCustomizationView[]> {
  return api.get<MyCustomizationView[]>('/customizations/mine').then((r) => r.data);
}
export function updateEntryCustomization(cid: number, body: EntryCustomizationPayload): Promise<MyCustomizationView> {
  return api.put<MyCustomizationView>(`/customizations/${cid}`, body).then((r) => r.data);
}
/** 型号配置页：逐项目提交登记清单（PATCH /admin/projects/:id 的 models，admin-only INFRA_FIELDS；空数组=清空） */
export function updateProjectModels(projectId: number, models: string[]): Promise<ProjectView> {
  return api.patch<ProjectView>(`/admin/projects/${projectId}`, { models }).then((r) => r.data);
}
/** 型号配置页数据源：admin 项目全量列表 */
export function fetchAdminProjects(): Promise<ProjectView[]> {
  return api.get<ProjectView[]>('/admin/projects').then((r) => r.data);
}
```

同文件两处类型扩档：`ProjectView`（行 18）末尾加 `models: string[]`；`UserAdminItem.role: 'admin' | 'user'` → `UserRole`（顶部 `import type { UserRole } from '@kb/shared';`——该包 web 已有先例引用）。

- **Step 7.4: 跑测试确认通过**

Run: `pnpm test:unit -- entry-view-model` → Expected: PASS（4 用例）。
Run: `pnpm --filter @kb/web exec tsc --noEmit` 或 `pnpm build` → Expected: 通过（`ProjectView.models` 新字段若有遗漏构造点会在此暴露）。

- **Step 7.5: 提交**

```bash
git add apps/web/src/api.ts apps/web/src/views/entry-view-model.ts apps/web/src/views/entry-view-model.spec.ts
git commit -m "feat(web): 录入面 api 函数与类型 + entry-view-model 纯函数（label 消歧/角色可见性/筛选/批量解析）" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8: 录入页 /customization-entry（表单卡 + 我的条目 + 编辑弹窗）

**Files:**
- Create: `apps/web/src/views/CustomizationEntryView.vue`
- Create: `apps/web/src/components/EntryFormDialog.vue`

**Interfaces:**
- Consumes: Task 7 的四个请求函数与 `modelOptionLabel`/`filterMyEntries`；`STATUS_LABELS`（`ledger-view-model.ts`，直接 import，不镜像）；`CustomizationFormDialog.vue` 的表单字段/docLinks 行编辑形态（**改造参照**）。
- Produces: 路由组件 `CustomizationEntryView`（Task 10 注册路由）；`EntryFormDialog` props `{ entry: MyCustomizationView; models: EntryModelOption[] }` + emits `saved: [view: MyCustomizationView]`。

- **Step 8.1: EntryFormDialog.vue（改造自 CustomizationFormDialog）**

与 `CustomizationFormDialog.vue` 的三点差异（其余表单字段、docLinks 行编辑、保存反馈、`#footer` 直接子节点形态全部照抄）：

```vue
<script setup lang="ts">
import { reactive, ref, watch, computed } from 'vue';
import { ElMessage } from 'element-plus';
import type { CustomizationStatus } from '@kb/shared';
import { updateEntryCustomization, type EntryModelOption, type EntryCustomizationPayload, type MyCustomizationView } from '../api';
import { STATUS_LABELS } from '../views/ledger-view-model';
import { modelOptionLabel } from '../views/entry-view-model';

const props = defineProps<{ entry: MyCustomizationView; models: EntryModelOption[] }>();
const emit = defineEmits<{ saved: [view: MyCustomizationView] }>();
const visible = defineModel<boolean>({ default: false });

/** 编辑不改 project_id：型号下拉只在本条目所属项目的登记型号 + 当前值兜底（登记可能已被管理员清掉） */
const options = computed<EntryModelOption[]>(() => {
  const fallback = { model: props.entry.models[0], projectId: props.entry.projectId, projectName: props.entry.projectName };
  const inProject = props.models.filter((o) => o.projectId === props.entry.projectId);
  return inProject.some((o) => o.model === fallback.model) ? inProject : [...inProject, fallback];
});
const form = reactive({ /* 同 CustomizationFormDialog；models 字段换为 modelIndex: number + 日期/可空字段同款 */ });

watch(visible, (open) => { if (open) { /* 预填：modelIndex = options 里 model 匹配项的下标；其余同款 */ } });

async function save(): Promise<void> {
  const o = options.value[form.modelIndex];
  // 三元组三项必填即时反馈（服务端同样强制）
  if (!form.customId.trim() || !o || !form.customDate) { ElMessage.warning('定制号、型号、定制日期三项必填'); return; }
  saving.value = true;
  try {
    const body: EntryCustomizationPayload = {
      customId: form.customId.trim(), model: o.model, customDate: form.customDate, projectId: props.entry.projectId,
      /* summary/category/customer/status/release*/ /*/docLinks 映射与 CustomizationFormDialog.save 逐字同款 */
    };
    const view = await updateEntryCustomization(props.entry.id, body);
    ElMessage.success('已保存');
    visible.value = false;
    emit('saved', view);
  } catch (e) {
    ElMessage.error(`保存失败：${(e as { response?: { data?: { message?: string } } }).response?.data?.message ?? '未知错误'}`);
  } finally { saving.value = false; }
}
</script>
```

模板：`el-dialog` 内 `el-form` 与 CustomizationFormDialog 同构，型号字段换成 `el-select v-model="form.modelIndex" filterable` + `el-option v-for="(o,i) in options" :key="`${o.projectId}:${o.model}`" :label="modelOptionLabel(o)" :value="i"`；**无修订区**（原组件本就无）。

- **Step 8.2: CustomizationEntryView.vue**

结构（PageHeader + 表单卡 + 表格卡）：

```vue
<template>
  <div class="kb-page">
    <PageHeader title="定制录入">
      <template #actions><span class="hint">选设备型号，自动落到对应项目台账；仅自己创建的条目可编辑</span></template>
    </PageHeader>

    <!-- 顶部表单卡：必填三项 + 折叠的可空属性/文档关联（design §5） -->
    <div class="kb-card form-card">
      <el-alert v-if="!loadingModels && modelOptions.length === 0" type="info" :closable="false"
        title="暂无已登记型号，请联系管理员在「型号配置」页登记" show-icon />
      <el-form label-width="88px">
        <el-form-item label="设备型号" required>
          <el-select v-model="form.optionIndex" filterable placeholder="选择型号（同名型号按项目名区分）" class="model-select">
            <el-option v-for="(o, i) in modelOptions" :key="`${o.projectId}:${o.model}`" :label="modelOptionLabel(o)" :value="i" />
          </el-select>
        </el-form-item>
        <el-form-item label="定制号" required><el-input v-model="form.customId" maxlength="64" placeholder="如 D20261101-01" class="mono" /></el-form-item>
        <el-form-item label="定制日期" required><el-date-picker v-model="form.customDate" type="date" value-format="YYYY-MM-DD" /></el-form-item>
        <el-collapse><el-collapse-item title="选填（可后补：类别 / 客户名 / 摘要 / 状态 / 发布记录 / 文档关联）">
          <!-- 字段与 docLinks 行编辑照抄 CustomizationFormDialog 的折叠区形态 -->
        </el-collapse-item></el-collapse>
        <el-form-item><el-button type="primary" :loading="saving" :disabled="modelOptions.length === 0" @click="submit">创建定制条目</el-button></el-form-item>
      </el-form>
    </div>

    <!-- 我的条目：号/型号/日期/状态/项目名/操作-编辑（无修订列、无 CSV、无全局浏览——MUST NOT） -->
    <div class="kb-card">
      <div class="toolbar"><el-input v-model="query" clearable placeholder="按定制号、型号、客户名或项目名筛选" class="search" /></div>
      <el-table :data="filtered" size="default">
        <el-table-column label="定制号" min-width="170"><template #default="{ row }"><span class="mono">{{ row.customId }}</span></template></el-table-column>
        <el-table-column label="型号" min-width="120"><template #default="{ row }">
          <el-tag v-for="m in row.models" :key="m" size="small" type="info">{{ m }}</el-tag></template></el-table-column>
        <el-table-column prop="customDate" label="定制日期" width="108" />
        <el-table-column label="状态" width="86"><template #default="{ row }">
          <el-tag size="small" :type="row.status === 'released' ? 'success' : row.status === 'closed' ? 'info' : 'warning'">{{ STATUS_LABELS[row.status as CustomizationStatus] }}</el-tag>
        </template></el-table-column>
        <el-table-column prop="projectName" label="所在项目" min-width="140" />
        <el-table-column label="操作" width="76"><template #default="{ row }">
          <el-button link type="primary" size="small" @click.stop="openEdit(row)">编辑</el-button></template></el-table-column>
        <template #empty>还没有定制条目，填上方表单创建第一条</template>
      </el-table>
    </div>

    <EntryFormDialog v-model="editVisible" :entry="editing" :models="modelOptions" @saved="onSaved" />
  </div>
</template>
```

script 要点（全部沿用台账页踩实的模式）：

```ts
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import type { CustomizationStatus } from '@kb/shared';
import {
  fetchEntryModels, fetchMyCustomizations, createEntryCustomization,
  type EntryModelOption, type MyCustomizationView,
} from '../api';
import { STATUS_LABELS } from './ledger-view-model';
import { filterMyEntries, modelOptionLabel } from './entry-view-model';
import PageHeader from '../components/PageHeader.vue';
import EntryFormDialog from '../components/EntryFormDialog.vue';

const modelOptions = ref<EntryModelOption[]>([]);
const mine = ref<MyCustomizationView[]>([]);
const form = ref({ optionIndex: null as number | null, customId: '', customDate: '' /* + 折叠区可空字段 */ });
const editing = ref<MyCustomizationView | null>(null);
const filtered = computed(() => filterMyEntries(mine.value, query.value));

async function submit(): Promise<void> {
  const o = form.value.optionIndex === null ? null : modelOptions.value[form.value.optionIndex];
  if (!o || !form.value.customId.trim() || !form.value.customDate) { ElMessage.warning('型号、定制号、定制日期三项必填'); return; }
  // 永远带 projectId：下拉 option 本身携带项目，同名型号在选项层面已消歧（服务端多命中 400 分支仅在裸调 API 时可达）
  const view = await createEntryCustomization({ model: o.model, projectId: o.projectId, customId: form.value.customId.trim(), customDate: form.value.customDate /* +可空字段 */ });
  ElMessage.success(`已创建 ${view.customId}（${view.projectName}）`);
  form.value = { optionIndex: null, customId: '', customDate: '' };   // 三项重置，折叠区可保留
  await loadMine();
}

function onSaved(view: MyCustomizationView): void {
  // 原地 Object.assign（台账页实证：splice 替换行对象会让 el-table 丢选中/闪行）
  const row = mine.value.find((e) => e.id === view.id);
  if (row) Object.assign(row, view);
}
```

- **Step 8.3: 组件级验证**

无组件单测（纯函数已在 Task 7 覆盖）；本步验证 = `pnpm build` 通过 + `pnpm dev:web` 手工冒烟（菜单入口在 Task 10 注册后才可见，可先直访 URL `http://localhost:5173/customization-entry`，api dev 需 `KB_API_PORT=3120` 且 vite 代理指向它）。

- **Step 8.4: 提交**

```bash
git add apps/web/src/views/CustomizationEntryView.vue apps/web/src/components/EntryFormDialog.vue
git commit -m "feat(web): 定制录入页——型号下拉(项目名消歧)+必填三项+可空折叠区+我的条目与编辑弹窗" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9: 型号配置页 /customization-models（admin-only，型号登记唯一入口）

**Files:**
- Create: `apps/web/src/views/ModelConfigView.vue`

**Interfaces:**
- Consumes: Task 7 的 `fetchAdminProjects`/`updateProjectModels`/`parseBulkModels`；Task 10 注册路由与菜单（admin 组）。
- Produces: 路由组件 `ModelConfigView`。

- **Step 9.1: 实现**

一屏列出全部项目（admin 全量），按项目行编辑、逐项目提交（design §3）：

```vue
<template>
  <div class="kb-page">
    <PageHeader title="型号配置">
      <template #actions><span class="hint">登记各项目的设备型号，供定制录入页下拉；空清单 = 未登记</span></template>
    </PageHeader>
    <div class="kb-card">
      <el-table :data="rows" v-loading="loading">
        <el-table-column prop="productSlug" label="产品" width="120" />
        <el-table-column prop="name" label="项目" min-width="150" />
        <el-table-column label="已登记型号" min-width="320">
          <template #default="{ row }">
            <el-tag v-for="m in row.draft" :key="m" closable size="small" type="info" class="mtag" @close="removeTag(row, m)">{{ m }}</el-tag>
            <span v-if="!row.draft.length" class="dim">未登记</span>
          </template>
        </el-table-column>
        <el-table-column label="添加" width="240">
          <template #default="{ row }">
            <el-input v-model="row.input" size="small" placeholder="输入型号回车添加" @keyup.enter="addTag(row)" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="200">
          <template #default="{ row }">
            <el-button size="small" type="primary" :disabled="!row.dirty" :loading="row.saving" @click="apply(row)">保存</el-button>
            <el-button size="small" @click="openBulk(row)">批量粘贴</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 批量粘贴对话框：#footer 必须是 el-dialog 直接子节点（el-dialog footer 嵌 v-if 会崩编译器——台账实证坑） -->
    <el-dialog v-model="bulkVisible" title="批量粘贴型号（每行一个，支持逗号/分号分隔）" width="520px">
      <el-input v-model="bulkText" type="textarea" :rows="8" placeholder="f9164-v200&#10;NVR120" />
      <template #footer>
        <el-button @click="bulkVisible = false">取消</el-button>
        <el-button type="primary" @click="applyBulk">并入并保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>
```

script 要点：

```ts
interface Row { id: number; productSlug: string; name: string; saved: string[]; draft: string[]; input: string; dirty: boolean; saving: boolean }
const rows = ref<Row[]>([]);

onMounted(async () => {
  const ps = await fetchAdminProjects();
  rows.value = ps.map((p) => ({ id: p.id, productSlug: p.productSlug, name: p.name,
    saved: [...p.models], draft: [...p.models], input: '', dirty: false, saving: false }));
});

function addTag(row: Row): void {
  const v = row.input.trim();
  if (v && !row.draft.includes(v)) row.draft = [...row.draft, v];   // 落库前去重排序由服务端归一负责
  row.input = ''; row.dirty = true;
}
function removeTag(row: Row, m: string): void { row.draft = row.draft.filter((x) => x !== m); row.dirty = true; }

async function apply(row: Row): Promise<void> {
  if (row.draft.length === 0) {
    // 空数组=清空登记，二次确认
    try { await ElMessageBox.confirm(`清空「${row.name}」的全部已登记型号？录入页下拉将不再出现该项目型号。`, '清空登记', { type: 'warning' }); }
    catch { return; }
  }
  row.saving = true;
  try {
    const view = await updateProjectModels(row.id, row.draft);
    row.saved = [...view.models]; row.draft = [...view.models]; row.dirty = false;   // 以服务端归一结果为准回填
    ElMessage.success(`已保存「${row.name}」的型号登记`);
  } catch (e) { ElMessage.error(/* 同款 message 提取 */); } finally { row.saving = false; }
}

function applyBulk(): void {
  if (!bulkRow.value) return;
  const parsed = parseBulkModels(bulkText.value);
  bulkRow.value.draft = [...new Set([...bulkRow.value.draft, ...parsed])];
  bulkRow.value.dirty = true; bulkText.value = ''; bulkVisible.value = false;
  void apply(bulkRow.value);   // 并入即提交（逐项目提交口径）
}
```

- **Step 9.2: 验证 + 提交**

Run: `pnpm build` → Expected: 通过。手工冒烟（admin 账号直访 `/customization-models`）：添加/删除/批量粘贴/清空确认/保存回显。

```bash
git add apps/web/src/views/ModelConfigView.vue
git commit -m "feat(web): 型号配置页 /customization-models——按项目 tags 编辑+批量粘贴+逐项目提交（admin-only 唯一登记入口）" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 10: 用户管理角色下拉 + 路由/守卫/菜单 + spec

**Files:**
- Modify: `apps/web/src/routes.ts`（两条新路由）
- Modify: `apps/web/src/router.ts`（`meta.roles` 守卫）
- Modify: `apps/web/src/App.vue`（协作/管理组菜单项 + 身份标签）
- Modify: `apps/web/src/views/UserManageView.vue`（角色下拉与展示）
- Test: Modify `apps/web/src/routes.spec.ts`（新增断言）

**Interfaces:**
- Consumes: Task 8/9 的两个视图组件；Task 7 的 `canUseEntry`/`roleLabel`；既有 `meta.admin` 守卫先例（`router.ts`）。
- Produces: 路由 `/customization-entry`（meta.roles=['admin','customizer']）与 `/customization-models`（meta.admin）；菜单「协作」组「定制录入」（admin/customizer 可见）、「管理」组「型号配置」（admin 可见）。

- **Step 10.1: 写失败测试**

`routes.spec.ts` 追加：

```ts
import { resolveActiveMenu } from './nav';

it('/customization-entry 命中 CustomizationEntryView，准入 admin/customizer', () => {
  const hit = router.resolve('/customization-entry');
  expect(hit.matched.length).toBeGreaterThan(0);
  expect(hit.meta.roles).toEqual(['admin', 'customizer']);
});

it('/customization-models 命中 ModelConfigView，admin-only', () => {
  const hit = router.resolve('/customization-models');
  expect(hit.matched.length).toBeGreaterThan(0);
  expect(hit.meta.admin).toBe(true);
});

it('菜单归一：两个新页面各自高亮自身菜单项（无需 PREFIX_MAP 登记，静态路径自高亮）', () => {
  expect(resolveActiveMenu('/customization-entry')).toBe('/customization-entry');
  expect(resolveActiveMenu('/customization-models')).toBe('/customization-models');
});
```

（`router.resolve(...).matched` 的组件断言写法参照文件内既有「命中 BrowseView」用例；若既有用例比对 component 引用，则 import 两个新视图做同款比对。）

- **Step 10.2: 跑测试确认失败**

Run: `pnpm test:unit -- routes` → Expected: FAIL——路由不存在（matched 为空）。

- **Step 10.3: 实现**

`routes.ts`（`/projects/:id/customizations` 之后）：

```ts
// 定制录入（customization-entry）：「协作」组菜单；准入 admin/customizer 由 router.beforeEach 的 meta.roles 闸
{ path: '/customization-entry', component: () => import('./views/CustomizationEntryView.vue'), meta: { roles: ['admin', 'customizer'] } },
// 型号配置（customization-entry）：「管理」组菜单；admin-only（复用既有 meta.admin 闸与「管理」组可见性）
{ path: '/customization-models', component: () => import('./views/ModelConfigView.vue'), meta: { admin: true } },
```

`router.ts`（`meta.admin` 块之后）：

```ts
// customization-entry：录入页准入 admin/customizer（普通 user 回列表，同 meta.admin 口径——避免 403 空页）
const roles = to.meta.roles as string[] | undefined;
if (roles) {
  await ensureAuthState();
  if (!roles.includes(authState.role)) return '/';
}
```

`App.vue`：

```vue
<!-- 「协作」组：评审/通知之后 -->
<el-menu-item v-if="canEntry" index="/customization-entry">定制录入</el-menu-item>
<!-- 「管理」组：产品管理/用户管理之后 -->
<el-menu-item index="/customization-models">型号配置</el-menu-item>
<!-- 侧栏身份标签改用三档映射 -->
<el-tag size="small" :type="isAdmin ? 'danger' : 'info'">{{ roleLabel(role) }}</el-tag>
```

script：`import { canUseEntry, roleLabel } from './views/entry-view-model';`，`const role = ref('');`，既有 watchEffect 里 `role.value = authState.role;`，`const canEntry = computed(() => canUseEntry(role.value));`。

`UserManageView.vue`：创建表单角色下拉（行 51-54）加 `<el-option label="定制录入员" value="customizer" />`（选项顺序：用户 / 管理员 / 定制录入员）；`form` 的 role 类型 `'user' as 'admin' | 'user'` → `'user' as UserRole`（`import type { UserRole } from '@kb/shared'`）；表格角色列（行 16）展示改 `roleLabel(row.role)`。

- **Step 10.4: 跑测试确认通过**

Run: `pnpm test:unit -- routes` → Expected: PASS（既有 18 + 新增 3）。
Run: `pnpm test:unit`（web 全量）→ Expected: 全绿。
Run: `pnpm build` → Expected: 通过。

- **Step 10.5: 提交**

```bash
git add apps/web/src/routes.ts apps/web/src/router.ts apps/web/src/App.vue apps/web/src/views/UserManageView.vue apps/web/src/routes.spec.ts
git commit -m "feat(web): 录入页/型号配置页路由与菜单 + meta.roles 守卫 + 用户管理角色下拉加定制录入员" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 4 组：文档

### Task 11: 文档扩节与核对

**Files:**
- Modify: `docs/kb-platform/customization-ledger.md`（扩节，不改既有六段语义）
- 核对（只读）: `docs/kb-platform/deploy.md`（确认无新增 `KB_*`，现状 26 个变量；**不修改**）

**Interfaces:** 无代码接口；产物供运维/用户按文档操作。

- **Step 11.1: 扩写 customization-ledger.md**

在既有六段（权限/条目模型/代码关联/CSV 导入/API 一览/审计/数据表/FAQ）之后追加「录入员面（customization-entry）」一章，含：

1. **角色与准入**：三档角色表（admin / user / customizer）；录入员账号由管理员在「用户管理」页创建（角色选「定制录入员」）；隔离口径一句话——customizer 对一切既有项目侧/管理侧端点 403/404 同形，唯一可用面是 `/customization` 端点族与录入页。
2. **型号登记**：入口 =「管理 → 型号配置」（`/customization-models`，admin-only，**唯一**入口，项目详情页无型号段）；操作走查（逐项目 tags 增删 / 批量粘贴 / 清空确认）；归一规则（trim/去空/去重/排序、每项 ≤64、≤50 项、空清单=未登记）；停用项目的型号自动从下拉消失。
3. **录入页使用指南**：`/customization-entry`（协作组菜单）走查——选型号（同名型号带项目名消歧）→ 填定制号与日期 → 提交落对应项目台账 → 「我的条目」编辑（可后补类别/客户名/摘要/状态/发布记录/文档关联）；边界三条（无修订关联、无 CSV 导入、仅自己创建的可编辑，他人条目 404 同形）。
4. **API 一览**（四端点表，含 400/403/404/409 分支与示例）。
5. **数据与审计**：`customizations.created_by` 语义（NULL=项目侧维护；删号不掉条目）；审计 kind 仍为 `customization`，录入面写入的 detail 带 `via: 'entry'`（时间线区分录入员与项目侧操作）。
6. **FAQ**：型号未登记怎么办 / 型号登记在多个项目怎么消歧（下拉天然带项目名；API 裸调须带 projectId）/ 录入员能看到项目代码吗（不能）。

同步在文档开头「权限」段补一行指向新章（录入员面入口）。

- **Step 11.2: deploy.md 核对**

Run: `grep -c '^| \`KB_' docs/kb-platform/deploy.md`
Expected: 26（与基线一致，本 change 零新增变量、零 compose 白名单改动）。不一致则停下排查，不得顺手改表。

- **Step 11.3: 提交**

```bash
git add docs/kb-platform/customization-ledger.md
git commit -m "docs: 定制台账文档扩节——录入员面（角色/型号登记/录入页/API/边界/审计 via）" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## 第 5 组：验证

### Task 12: 全量验证（构建/单测/迁移双向/curl E2E/Playwright/冒烟）

**Files:** 无新增代码文件；证据为命令输出与 `/tmp/kb-e2e/shots/` 截图（不入库）。

- **Step 12.1: 全仓构建 + 单测**

Run: `pnpm build` && `pnpm test:unit`
Expected: build 通过；单测全绿。记录总数（基线 1396 + 本 change 新增：users.validation 2 + projects-models 3 + customizations 3 + customization-entry 9 + role-isolation 4 + entry-view-model 4 + routes 3 = 28，以实际为准登记进验证报告）。

- **Step 12.2: 迁移双向 + 结构核对**

Run（前置 nvm v24 与 `pnpm dev:pg`）:

```bash
pnpm --filter @kb/db migration:revert   # 回滚 0017（期望成功）
pnpm migrate                            # 前滚回 0017（期望成功）
```

psql 核对：`projects.models text[] NOT NULL DEFAULT '{}'`；`customizations.created_by integer NULL`，外键 `users(id) ON DELETE SET NULL`；外键行为抽查——`DELETE FROM users WHERE id=<e2e 录入员>` 后其条目仍在且 `created_by IS NULL`（然后清理条目、重建录入员供后续步骤，或把本抽查排在 E2E 末尾）。

- **Step 12.3: curl API E2E 全链路**

api dev 前置 `KB_API_PORT=3120`。cookie 会话按既有 curl 惯例（login 存 cookie）。链路与期望：

1. admin 登录 → `POST /admin/users` `{username:'e2e-entry', password:'e2e-entry-123', email:'e2e-entry@example.com', role:'customizer'}` → **201**，回显 role=customizer。
2. e2e-entry 登录 → `GET /auth/me` → role=**customizer**。
3. `GET /customizations/models`（customizer）→ **200 []**（尚无登记）。
4. admin `PATCH /admin/projects/<fgv100Id>` `{models:[" f9164-v200 ","NVR120","f9164-v200"]}` → 200，回显 `models:["NVR120","f9164-v200"]`（归一钉住）。
5. customizer `GET /customizations/models` → **200**，两条 `f9164-v200`（带 fgv100 项目名）+ 一条 `NVR120`。
6. customizer `POST /customizations` `{model:"Y-404", customId:"E-1", customDate:"2026-10-26"}` → **400「型号未登记…」**。
7. admin 给第二个项目登记 `f9164-v200` → customizer POST 不带 projectId → **400「该型号登记在多个项目…」**；带 fgv100 的 projectId → **201**，响应含 projectId/projectName；psql 复核该行 `created_by = <e2e-entry id>`、`models = '{f9164-v200}'`。
8. 重复同三元组 POST → **409**「相同定制号、型号、日期的条目已存在」。
9. `GET /customizations/mine` → **200** 恰一条（带项目名；admin 项目侧建的条目不可见）。
10. `PUT /customizations/<cid>` 改 summary → **200**；`PUT /customizations/<项目侧 NULL 条目 cid>` → **404「定制条目不存在」**（同形）。
11. 隔离复核：customizer `GET /admin/projects/<id>/customizations` → **403**；`GET /projects/<id>` → **404「项目不存在」**；普通 user `POST /customizations` → **403**；admin `POST /customizations`（带 model+projectId）→ **201**（admin 代用，created_by=admin 自己）。
12. 审计：`SELECT detail FROM sync_events WHERE kind='customization' ORDER BY id DESC LIMIT 3` → create/update 的 detail 含 `"via":"entry"`；项目侧（步骤 4 之外任一台账操作）审计无 `via` 键。
13. 清理：删除 e2e 条目与测试账号（或按 Step 12.2 的删号抽查顺序安排）。

- **Step 12.4: Playwright UI 走查**

`/tmp/kb-e2e`（chromium-1187，脚本与截图不入库，同 customization-ledger 惯例）。链路与断言：

1. customizer 登录 → 侧栏「协作」组出现「定制录入」、**无**「管理」组 → 进录入页。
2. 型号下拉：选项 label 形如 `f9164-v200（FGV100 视频监控）`（消歧 label 钉住）。
3. 填号与日期提交 → 成功提示含项目名 → 「我的条目」出现新行（号/型号/日期/状态/项目名）。
4. 行内「编辑」→ 弹窗（无修订区）改摘要保存 → 行原地更新；**刷新后仍在**（持久化）。
5. admin 登录 → 「管理 → 型号配置」→ 添加型号 + 批量粘贴 → 保存后回显（服务端归一顺序）；回录入页下拉出现新型号。
6. 普通 user 登录 → 侧栏无「定制录入」，直访 `/customization-entry` 被守卫弹回列表。

截图存 `/tmp/kb-e2e/shots/`。

- **Step 12.5: 冒烟回归**

Run: `API_URL=http://127.0.0.1:3120 pnpm smoke`
Expected: 通过（api 健康、pg/redis、worker 队列）。

- **Step 12.6: 汇总提交（如尚有零散工作树改动）**

```bash
git status   # 确认无遗漏文件
git add -A && git commit -m "test: customization-entry 验证证据落档说明（若无可并入上一提交则跳过）" -m "Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

（验证证据汇总进 Comet Verify 阶段的验证报告，不在本计划内落文件。）

---

## 遗留与后续（记录自 Design Doc §7，非本计划待办）

- 型号登记暂无批量导入文件（管理员手输清单足够 v1；批量粘贴文本框已覆盖 90% 场景）。
- 录入员改密/自助面沿用既有用户机制，不在本 change。
- 发布系统接入后的 release 四字段降级旁证等，随台账侧遗留一并跟踪。

## 自检结论（writing-plans Self-Review）

- **Spec 覆盖**：delta spec `customization-entry` 五条 Requirement ↔ Task 2/6（角色与准入隔离）、Task 3（型号登记）、Task 5（下拉与项目解析 + 我的条目与编辑边界）、Task 8（录入页面）；delta spec `customization-ledger`（created_by 归属、全局面写路径）↔ Task 1/4/5。Design Doc §1 落点表全部进 Task 2；§2 迁移进 Task 1；§3 配置页进 Task 3/9；§4 四端点与 via 审计进 Task 4/5；§5 web 面（/customization-entry、/customization-models、api.ts 函数名）进 Task 7-10；§6 测试面进各 Task 与 Task 12。tasks.md 五组勾选项逐条有归属（见开头对应表），无缺项。
- **类型一致性**：`createAs(projectId, body, actor)` / `update(..., via?: 'entry')` / `groupCustomizationViews` 在 Task 4 定义、Task 5 消费一致；web 侧 `EntryModelOption`/`MyCustomizationView`/`EntryCustomizationPayload` 与 `fetchEntryModels` 等四函数在 Task 7 定义、Task 8/9 消费一致；`meta.roles` 在 Task 10 定义并断言。
- **无占位符**：所有代码步骤给出可用代码或逐字迁移指令；两处显式标注「以既有 spec/夹具真实名为准」的适配点（customizations.service.spec 夹具名、ProjectsService 构造参数）均给出断言不变前提下的调整规则，不属 TBD。
- **关键裁决引用**：零迁移角色扩档（§1）、迁移 1760000000017（§2）、INFRA_FIELDS 口径（§3）、createAs + via:'entry'（§4）、型号配置页 /customization-models 唯一入口（§3）、录入页 /customization-entry（§5）、修订留项目侧（决策 5）、created_by 唯一边界（决策 3）——全部落进对应任务。

## 任务完成映射（tasks.md 权威清单）

- [x] **组1 · 迁移 1760000000017…（已完成，证据见上）** <!-- comet-task:b3fc128c-c93b-47b3-8516-23cef23e51d5 -->
- [x] **组1 · entity 列同步…（已完成，证据见上）** <!-- comet-task:e3b88c88-b23f-415b-93fe-a32942f948ae -->
- [x] **组1 · shared：角色类型…（已完成，证据见上）** <!-- comet-task:b30142be-a80b-44a8-8bb3-2604b1eaa890 -->
- [x] **组2 · projects：PATCH…（已完成，证据见上）** <!-- comet-task:3a66fc9e-a4e8-4efb-9987-3d80beed64f4 -->
- [x] **组2 · 顶层 /customizations…（已完成，证据见上）** <!-- comet-task:9bb43ba6-0ea6-4cb5-b5fe-c50c4bcad8af -->
- [x] **组2 · users：角色扩档…（已完成，证据见上）** <!-- comet-task:7fe70989-c25a-46c4-a67d-95c3419063f6 -->
- [x] **组2 · 单测：角色隔离…（已完成，证据见上）** <!-- comet-task:c3a89e30-3b18-4e48-8c5b-5b2578d509e2 -->
- [x] **组3 · api.ts：新端点…（已完成，证据见上）** <!-- comet-task:89b3ca25-e0b5-4012-a9d8-7bdbf59e3319 -->
- [x] **组3 · /customization-entry 页…（已完成，证据见上）** <!-- comet-task:fa857070-9f13-47cc-afc0-5c9388e51f60 -->
- [x] **组3 · 型号配置页…（已完成，证据见上）** <!-- comet-task:a6e0c2f8-065d-41a6-a7e9-dca22201962e -->
- [x] **组3 · 用户管理页角色…（已完成，证据见上）** <!-- comet-task:a6f91282-492e-41a9-810b-b0a11469ee1d -->
- [x] **组3 · 路由 + 菜单归一…（已完成，证据见上）** <!-- comet-task:62023702-a46c-4839-a127-b6d97c1d4491 -->
- [x] **组4 · docs/kb-platform…（已完成，证据见上）** <!-- comet-task:da999c40-f9ce-4f86-b520-b40011596ec2 -->
- [x] **组5 · pnpm build 全仓…（已完成，证据见上）** <!-- comet-task:57a126a6-4ce7-40b5-ba87-9d8b9b9dac47 -->
- [x] **组5 · 迁移 revert…（已完成，证据见上）** <!-- comet-task:27dc4ba1-3086-42b7-9a63-b569849193eb -->
- [x] **组5 · curl E2E…（已完成，证据见上）** <!-- comet-task:103fcc19-cf2e-484d-a2b4-bef9d0e6c8aa -->
- [x] **组5 · Playwright UI…（已完成，证据见上）** <!-- comet-task:edf694e6-fa0f-4100-8465-9c15f02e98a3 -->
- [x] **组5 · pnpm smoke…（已完成，证据见上）** <!-- comet-task:01876b93-4771-4cc8-bcbc-6ce0a1b0174e -->
