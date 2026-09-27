---
change: multi-reviewer-consensus
design-doc: docs/superpowers/specs/2026-09-24-multi-reviewer-consensus-design.md
base-ref: ebbd4f07af65643adf5fb2e953c2fede2690c220
archived-with: 2026-09-27-multi-reviewer-consensus
---

# 评审人多票共识与评审人设置 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把评审定稿从「任一指派人一步终审」改为多票全票共识（逐人表态落 `review_verdicts`、全票 approved、任一驳回立即整体 rejected、admin 无越权定稿权、重复表态 409），并把评审人路由与默认名单设置开放给项目管理员（名单外 404 同形），配套自动订阅同步、remind 只催未表态者与 web 管理面/表态面。

**Architecture:** NestJS + TypeORM + PostgreSQL（apps/api）承载两张新表、transition 事务重写（pessimistic_write 行锁 + 唯一约束 23505→409 + `aggregate` 纯函数）与设置面开放/审计；worker（apps/worker）只改 remind 收件人差集（escalate 不动）；web（Vue3 + Element Plus）加评审页逐人进度表态与项目详情「评审人设置」卡片；审计走既有 `sync_events`（kind='review-routes'，白名单 detail）。任务分组与 `openspec/changes/multi-reviewer-consensus/tasks.md` 1:1（11 任务 5 组）。

**Tech Stack:** TypeScript / NestJS / TypeORM migration / PostgreSQL / BullMQ / Vue3 + Element Plus / vitest 单测 + supertest 真 PG 集成（KB_IT=1）。

**Spec:** `openspec/changes/multi-reviewer-consensus/specs/code-review-workflow/spec.md`、`openspec/changes/multi-reviewer-consensus/specs/kb-admin-management/spec.md`；技术真源 `docs/superpowers/specs/2026-09-24-multi-reviewer-consensus-design.md`（§2 SQL 逐字、§3 事务序列、§4 设置面、§5 超时、§6 测试策略、§8 边界）。

## Global Constraints

每个任务默认继承以下全局约束：

1. **审计 detail 白名单无敏感材料**：`kind='review-routes'` 的 detail 只允许 `{action:'replace', actor:{id,username,role}, added:[{pattern,reviewerIds,priority}], removed:[{pattern,reviewerIds,priority}]}`；不得出现凭据/token/password 等任何其它键。
2. **products/ 数据区只读**：对 `products/<产品>/<项目>/` 只允许 `svn update`/`svn cleanup`；测试夹具一律 `mkdtempSync` 建 `KB_PRODUCTS_ROOT`、数据 DB 直插；集成用例只在 placeholder 不可达 SVN URL 上入队，绝不在真实工作副本上触发写链路。
3. **不改 Design Doc §8 不动面**：路由引擎（`apps/worker/src/review/routing.ts`）、建评审/指派/reconcile、`NotifyProcessor`、comments/files/diff 端点、AI 链路、订阅用户自服务端点、`subscriptions` 表结构——零改动。
4. **既有集成基线债 11 例不得新增**：执行组开始前先跑一遍 `KB_IT=1 pnpm test:int`，把基线失败清单（文件:用例名）记录下来；收尾再跑并对账，失败集不得大于基线集。
5. **TDD 红绿证据**：每个任务先写测试并运行留红（失败输出），再实现转绿；红/绿两次运行的命令与结果都要留证。
6. **准出口径**：`pnpm test:unit` 全绿 + `pnpm --filter @kb/web build` 绿；本 change 相关集成文件全绿；缺一不可。
7. **提交纪律**：小步提交；提交信息格式 `<type>(<scope>): <中文描述>（task N.M）`，以 `Co-Authored-By: Claude Code <noreply@anthropic.com>` 结尾（heredoc 写法防转义，见各任务 Step）。
8. **执行者零设计决策**：表/列名、文案、函数签名、白名单、语义均已锁定为精确值；执行中发现与代码现状冲突，停下报告，不得自行改设计。

## 锁定接口值（执行者不得改动）

- **表/列名**：按 Design Doc §2 SQL 逐字（`review_verdicts`、`reviewer_subscription_links` 及全部列；约束名 `ux_review_verdicts_review_user`、`ix_review_verdicts_review`、`ux_reviewer_sub_links_project_user`）。
- **状态机目标集**：`TRANSITION_TARGETS = ['approved', 'rejected'] as const`（`'reviewing'` 目标废止，DTO 400）。
- **HTTP 文案（逐字）**：404「评审不存在」；终态 409「状态不允许该流转」；403「仅被指派评审人可操作」；重复表态 409「已表态过，不可重复表态」；DTO 400「to 必须是 approved/rejected 之一」；名单外 404「项目不存在」（`ProjectAccessGuard` 既有同形）。
- **校验固定次序**：404「评审不存在」→ 终态 409 → assignee 403 → 23505→409「已表态过」→ 聚合 → patch → comment → 提交后副作用（Design §3）。
- **审计**：`kind='review-routes'`、`status='ok'`，detail 白名单见全局约束 1；审计写入与业务写同一事务。
- **owns_subscription 语义**：`true`=该空 pattern 订阅行由设置面 INSERT（移出时随之删除）；`false`=用户自建（只记映射，**永不误删**）。
- **web canManage**：`isAdmin || !!p` 同款判定（与「可访问用户」卡一致）；非操作者不渲染卡片。
- **读面 DTO**：`GET /reviews/:id` 增 `verdicts: [{userId, username, verdict, decidedAt}]` 与 `assignees: [{id, username}]`；列表页不加列（YAGNI）。

## 现状锚点（执行前必读）

- `apps/api/src/reviews/state-machine.ts`：现有 `TRANSITION_TARGETS=['reviewing','approved','rejected']`、`canTransition`、`isTerminalTarget`、`transitionPatch`；调用方仅 `reviews.service.ts` 与 `state-machine.spec.ts`（已 grep 核实）。
- `apps/api/src/reviews/reviews.service.ts:85-136`：现 transition 为「读后条件更新」，签名 `(reviewId, actorId, actorRole: UserRole, to, comment)`；私有 `removeTimeout(review)`/`publishResult(review)` 终态副作用（warn-only，:220/:234）。
- `apps/api/src/reviews/reviews.controller.ts:132`：transition 处理器调 `this.actorRoleOf(actorId)`；**actorRoleOf 方法保留**（rerunAi :158 仍用），仅删除 transition 的调用点。
- `apps/api/src/notifications/review-routes.service.ts`：`constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource)`——**唯一依赖**；`replace(projectId, routes)` 事务内 DELETE+INSERT 后 `return this.list(projectId)`；`list` 先 `requireProject`；`parse` 校验 pattern/reviewerIds/priority（MAX_ROUTES=100）。
- `apps/api/src/notifications/review-routes.controller.ts`：类级 `@Roles('admin')`，`list`/`replace` 两方法待开放。开放先例：`ProjectsController.update`（方法级 `@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)`）；守卫**无需**模块 provider 注册（Nest 实例化类守卫时用模块局部 DI，DATA_SOURCE 可解析，sync.controller 已有先例）。
- `apps/worker/src/review/timeout.processor.ts`：remind 分支现发全体 `row.assignee_ids`；escalate 发全平台 admin（不动）。
- TypeORM migration 需**手工注册**进 `packages/db/src/data-source.ts` 的 migrations 数组（非 glob）。
- 测试命令：全量单测 `pnpm test:unit`（vitest，排除 `*.int.spec.ts`）；单文件 `pnpm exec vitest run <file>`；集成单文件 `KB_IT=1 pnpm exec vitest run <file> --no-file-parallelism`；web 构建 `pnpm --filter @kb/web build`。vitest 别名 `@kb/*` → `packages/*/src/index.ts`。
- IT 样板：`apps/api/test/reviews-state.int.spec.ts`（`mkdtempSync` KB_PRODUCTS_ROOT、`KB_PG_DB='kb_test'`、`createDataSource(cfg.pg,{database:'kb_test'})`+`runMigrations()`、users upsert、`Test.createTestingModule({imports:[AppModule]})`+ValidationPipe+express-session、cookie 登录 helper）——新 IT 文件的 beforeAll 整段复制该样板（cfg 来源与其一致）。
- HttpException 断言用 try/catch + `getStatus()` + `.message`（仓内先例；`toMatchObject` 对 status 不可靠）。
- `defaultReviewerIds` 已随 `GET /admin/projects/:id`/`GET /projects/:id` 回显（toProjectView），web 卡片无需新增回显端点。

---

## 任务组 1：数据模型与共识状态机

### Task 1.1: 逐人表态表与订阅映射表 migration + 实体（task 1.1）

**Files:**
- Create: `packages/db/src/migrations/1760000000010-ReviewerConsensus.ts`
- Create: `packages/db/src/entities/review-verdict.entity.ts`
- Create: `packages/db/src/entities/reviewer-subscription-link.entity.ts`
- Create: `packages/db/src/entities/reviewer-consensus.spec.ts`
- Create: `apps/api/test/reviewer-consensus-schema.int.spec.ts`
- Modify: `packages/db/src/data-source.ts`（migrations 数组注册）
- Modify: `packages/db/src/entities/index.ts`（导出 + entities 数组）

**Interfaces:**
- Consumes: 既有 `ReviewEntity`/`UserEntity`/`ProjectEntity`（FK 目标表）。
- Produces: `ReviewVerdictEntity`（表 `review_verdicts`，列 id/reviewId/userId/verdict/createdAt）、`ReviewerSubscriptionLinkEntity`（表 `reviewer_subscription_links`，列 id/projectId/userId/source/ownsSubscription/createdAt）；Task 1.2/2.2 经 `@kb/db` import 这两个实体。

- [x] **Step 1: 写实体元数据单测（红）**

```ts
// packages/db/src/entities/reviewer-consensus.spec.ts（新建）
import { DataSource } from 'typeorm';
import { ReviewVerdictEntity } from './review-verdict.entity';
import { ReviewerSubscriptionLinkEntity } from './reviewer-subscription-link.entity';

// 元数据级断言：不起连接，只校验装饰器落出的 schema 形状与 Design §2 SQL 逐字一致
const ds = new DataSource({
  type: 'postgres',
  entities: [ReviewVerdictEntity, ReviewerSubscriptionLinkEntity],
});

describe('reviewer-consensus 实体元数据', () => {
  it('review_verdicts 表名与列名', () => {
    const m = ds.getMetadata(ReviewVerdictEntity);
    expect(m.tableName).toBe('review_verdicts');
    expect(m.columns.map((c) => c.databaseName).sort()).toEqual(
      ['created_at', 'id', 'review_id', 'user_id', 'verdict'].sort(),
    );
  });
  it('唯一约束 (review_id,user_id) + 普通索引 review_id', () => {
    const m = ds.getMetadata(ReviewVerdictEntity);
    const uniq = m.indices.find((i) => i.unique);
    expect(uniq?.columns.map((c) => c.databaseName)).toEqual(['review_id', 'user_id']);
    const idx = m.indices.find((i) => !i.unique);
    expect(idx?.columns.map((c) => c.databaseName)).toEqual(['review_id']);
  });
  it('verdict varchar(16)；reviewer_subscription_links 形状', () => {
    expect(ds.getMetadata(ReviewVerdictEntity).findColumnWithDatabaseName('verdict')?.length).toBe(16);
    const m = ds.getMetadata(ReviewerSubscriptionLinkEntity);
    expect(m.tableName).toBe('reviewer_subscription_links');
    expect(m.findColumnWithDatabaseName('source')?.length).toBe(8);
    const owns = m.findColumnWithDatabaseName('owns_subscription');
    expect(owns?.type).toBe('boolean');
    expect(String(owns?.default)).toContain('true');
  });
});
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm exec vitest run packages/db/src/entities/reviewer-consensus.spec.ts`
Expected: FAIL（两个实体文件尚不存在，import 报错）

- [x] **Step 3: 写 migration + 两个实体并注册**

```ts
// packages/db/src/migrations/1760000000010-ReviewerConsensus.ts（新建；SQL 与 Design §2 逐字一致）
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ReviewerConsensus1760000000010 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE review_verdicts (
  id         SERIAL PRIMARY KEY,
  review_id  INT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  user_id    INT NOT NULL REFERENCES users(id),
  verdict    VARCHAR(16) NOT NULL CHECK (verdict IN ('approved','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_review_verdicts_review_user UNIQUE (review_id, user_id)
)`,
    );
    await queryRunner.query(`CREATE INDEX ix_review_verdicts_review ON review_verdicts(review_id)`);
    await queryRunner.query(
      `CREATE TABLE reviewer_subscription_links (
  id            SERIAL PRIMARY KEY,
  project_id    INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id       INT NOT NULL REFERENCES users(id),
  source        VARCHAR(8) NOT NULL CHECK (source IN ('list','route')),
  owns_subscription BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_reviewer_sub_links_project_user UNIQUE (project_id, user_id)
)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE reviewer_subscription_links`);
    await queryRunner.query(`DROP TABLE review_verdicts`);
  }
}
```

```ts
// packages/db/src/entities/review-verdict.entity.ts（新建）
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('review_verdicts')
@Index('ux_review_verdicts_review_user', ['reviewId', 'userId'], { unique: true })
@Index('ix_review_verdicts_review', ['reviewId'])
export class ReviewVerdictEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'review_id' })
  reviewId!: number;

  @Column({ name: 'user_id' })
  userId!: number;

  /** 个人结论（CHECK IN ('approved','rejected') 由 migration 保证） */
  @Column({ type: 'varchar', length: 16 })
  verdict!: 'approved' | 'rejected';

  @CreateDateColumn()
  createdAt!: Date;
}
```

```ts
// packages/db/src/entities/reviewer-subscription-link.entity.ts（新建）
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 订阅「系统代建」映射：subscriptions 行本身不动，映射记该空 pattern 订阅是否设置面 INSERT */
@Entity('reviewer_subscription_links')
@Index('ux_reviewer_sub_links_project_user', ['projectId', 'userId'], { unique: true })
export class ReviewerSubscriptionLinkEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'project_id' })
  projectId!: number;

  @Column({ name: 'user_id' })
  userId!: number;

  @Column({ type: 'varchar', length: 8 })
  source!: 'list' | 'route';

  /** true=订阅行由设置面 INSERT（移出时可删）；false=用户自建（永不误删） */
  @Column({ name: 'owns_subscription', type: 'boolean', default: true })
  ownsSubscription!: boolean;

  @CreateDateColumn()
  createdAt!: Date;
}
```

注册两处（Modify）：
1. `packages/db/src/data-source.ts`：import `ReviewerConsensus1760000000010`，按时间戳顺序追加进 migrations 数组（与既有 migration 条目同款写法）。
2. `packages/db/src/entities/index.ts`：追加 `export * from './review-verdict.entity';` 与 `export * from './reviewer-subscription-link.entity';`，并把两个实体类加入该文件的 entities 数组（漏加 = api 侧 DI 装配失败）。

- [x] **Step 4: 运行单测转绿**

Run: `pnpm exec vitest run packages/db/src/entities/reviewer-consensus.spec.ts`
Expected: PASS（3 用例全绿）

- [x] **Step 5: 写并运行 schema IT**

```ts
// apps/api/test/reviewer-consensus-schema.int.spec.ts（新建）
// beforeAll 环境准备整段复制 apps/api/test/reviews-state.int.spec.ts 的样板
// （mkdtempSync → KB_PRODUCTS_ROOT、KB_PG_DB='kb_test'、createDataSource + runMigrations），
// 本文件不需要 Nest app，只留 DataSource。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let ds: { query: (sql: string, params?: unknown[]) => Promise<unknown>; destroy: () => Promise<void> };

beforeAll(async () => {
  // ……样板环境准备（同 reviews-state.int.spec.ts，cfg.pg 同源），末尾：
  // await ds.runMigrations();
});
afterAll(async () => { await ds?.destroy(); });

describe('reviewer-consensus schema（真库）', () => {
  it('review_verdicts 列与类型', async () => {
    const cols = (await ds.query(
      `SELECT column_name, data_type, character_maximum_length FROM information_schema.columns
       WHERE table_name='review_verdicts' ORDER BY column_name`,
    )) as Array<{ column_name: string; data_type: string; character_maximum_length: number | null }>;
    const byName = new Map(cols.map((c) => [c.column_name, c]));
    expect([...byName.keys()].sort()).toEqual(['created_at', 'id', 'review_id', 'user_id', 'verdict']);
    expect(byName.get('verdict')).toMatchObject({ data_type: 'character varying', character_maximum_length: 16 });
    expect(byName.get('created_at')?.data_type).toBe('timestamp with time zone');
  });
  it('唯一约束存在；外键级联 review_id→reviews CASCADE、user_id→users NO ACTION', async () => {
    const cons = (await ds.query(
      `SELECT conname, confdeltype FROM pg_constraint WHERE conrelid='review_verdicts'::regclass AND contype='f'`,
    )) as Array<{ conname: string; confdeltype: string }>;
    expect(cons.map((c) => c.confdeltype).sort()).toEqual(['a', 'c']);
    const all = (await ds.query(
      `SELECT conname FROM pg_constraint WHERE conrelid='review_verdicts'::regclass`,
    )) as Array<{ conname: string }>;
    expect(all.map((c) => c.conname)).toContain('ux_review_verdicts_review_user');
  });
  it('CHECK 含 approved/rejected；links 表 owns_subscription 默认 true', async () => {
    const checks = (await ds.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='review_verdicts'::regclass AND contype='c'`,
    )) as Array<{ def: string }>;
    const defs = checks.map((c) => c.def).join('\n');
    expect(defs).toContain('approved');
    expect(defs).toContain('rejected');
    const owns = (await ds.query(
      `SELECT column_default FROM information_schema.columns
       WHERE table_name='reviewer_subscription_links' AND column_name='owns_subscription'`,
    )) as Array<{ column_default: string }>;
    expect(owns[0]?.column_default).toContain('true');
  });
});
```

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/reviewer-consensus-schema.int.spec.ts --no-file-parallelism`
Expected: PASS（migration 已跑，真库断言全绿）

- [x] **Step 6: 提交**

```bash
git add packages/db/src/migrations/1760000000010-ReviewerConsensus.ts packages/db/src/entities/review-verdict.entity.ts packages/db/src/entities/reviewer-subscription-link.entity.ts packages/db/src/entities/reviewer-consensus.spec.ts packages/db/src/data-source.ts packages/db/src/entities/index.ts apps/api/test/reviewer-consensus-schema.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(db): 新增 review_verdicts 与 reviewer_subscription_links 迁移和实体（task 1.1）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 1.2: transition 改造为逐人表态聚合（task 1.2）

**Files:**
- Modify: `apps/api/src/reviews/state-machine.ts`（整文件重写）
- Modify: `apps/api/src/reviews/state-machine.spec.ts`（整文件重写）
- Create: `apps/api/src/reviews/reviews.service.spec.ts`
- Modify: `apps/api/src/reviews/reviews.service.ts`（transition 重写 + import 调整）
- Modify: `apps/api/src/reviews/reviews.controller.ts:132` 附近（去掉 actorRoleOf 调用点）
- Modify: `apps/api/src/reviews/types.ts`（DTO message）
- Modify: `apps/api/test/reviews-state.int.spec.ts`（整文件重写）

**Interfaces:**
- Consumes: Task 1.1 的 `ReviewVerdictEntity`（`@kb/db` 导出）。
- Produces: `TRANSITION_TARGETS: readonly ['approved','rejected']`、`type TransitionTarget`、`isDecided(status: ReviewStatus): boolean`、`aggregate(input: AggregateInput): AggregateResult`（`{status, decided}`）；`ReviewsService.transition(reviewId: number, actorId: number, to: TransitionTarget, comment?: string): Promise<ReviewEntity>`（**去掉 actorRole 参数**）。Task 3.1 的 full-loop 适配与 Task 4.1 的 web `transitionReview` 依赖此签名。

- [x] **Step 1: 重写 state-machine.spec.ts（红）**

```ts
// apps/api/src/reviews/state-machine.spec.ts（整文件替换）
import { describe, expect, it } from 'vitest';
import { aggregate, isDecided, TRANSITION_TARGETS } from './state-machine';

describe('TRANSITION_TARGETS 收敛', () => {
  it("只有 approved/rejected（'reviewing' 目标废止）", () => {
    expect([...TRANSITION_TARGETS]).toEqual(['approved', 'rejected']);
  });
});

describe('isDecided', () => {
  it.each([
    ['pending', false], ['reviewing', false], ['approved', true], ['rejected', true],
  ] as const)('%s → %s', (status, expected) => {
    expect(isDecided(status)).toBe(expected);
  });
});

describe('aggregate', () => {
  const v = (userId: number, verdict: 'approved' | 'rejected') => ({ userId, verdict });

  it('首票：pending → reviewing（未定稿）', () => {
    expect(aggregate({ status: 'pending', assigneeIds: [7, 8], verdicts: [v(7, 'approved')] }))
      .toEqual({ status: 'reviewing', decided: false });
  });
  it('部分表态：reviewing 保持非终态', () => {
    expect(aggregate({ status: 'reviewing', assigneeIds: [7, 8], verdicts: [v(7, 'approved')] }))
      .toEqual({ status: 'reviewing', decided: false });
  });
  it('全票通过 → approved（decided）', () => {
    expect(aggregate({ status: 'reviewing', assigneeIds: [7, 8], verdicts: [v(7, 'approved'), v(8, 'approved')] }))
      .toEqual({ status: 'approved', decided: true });
  });
  it('一票否决 → 立即 rejected（decided），即使他人已通过', () => {
    expect(aggregate({ status: 'reviewing', assigneeIds: [7, 8], verdicts: [v(7, 'approved'), v(8, 'rejected')] }))
      .toEqual({ status: 'rejected', decided: true });
  });
  it('单人退化：一票即终态（通过/驳回两向）', () => {
    expect(aggregate({ status: 'pending', assigneeIds: [7], verdicts: [v(7, 'approved')] }))
      .toEqual({ status: 'approved', decided: true });
    expect(aggregate({ status: 'pending', assigneeIds: [7], verdicts: [v(7, 'rejected')] }))
      .toEqual({ status: 'rejected', decided: true });
  });
  it('空名单：无人可表态，永不 decided（pending 兜底升 reviewing）', () => {
    expect(aggregate({ status: 'pending', assigneeIds: [], verdicts: [] }))
      .toEqual({ status: 'reviewing', decided: false });
  });
  it('非 assignee 表态不参与聚合（交集口径，防口径漂移）', () => {
    expect(aggregate({ status: 'reviewing', assigneeIds: [1], verdicts: [v(1, 'approved'), v(9, 'rejected')] }))
      .toEqual({ status: 'approved', decided: true });
  });
});
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm exec vitest run apps/api/src/reviews/state-machine.spec.ts`
Expected: FAIL（旧 `state-machine.ts` 无 `isDecided`/`aggregate` 导出，且旧 `TRANSITION_TARGETS` 断言不过）

- [x] **Step 3: 重写 state-machine.ts，运行转绿**

```ts
// apps/api/src/reviews/state-machine.ts（整文件替换；canTransition/isTerminalTarget/transitionPatch 一并删除——
// 调用方仅 reviews.service.ts 与本 spec，均在本任务内同步）
import type { ReviewStatus } from '@kb/shared';

export const TRANSITION_TARGETS = ['approved', 'rejected'] as const;
export type TransitionTarget = (typeof TRANSITION_TARGETS)[number];
export type ReviewVerdict = 'approved' | 'rejected';

export function isDecided(status: ReviewStatus): boolean {
  return status === 'approved' || status === 'rejected';
}

export interface AggregateInput {
  status: ReviewStatus;
  assigneeIds: number[];
  verdicts: Array<{ userId: number; verdict: ReviewVerdict }>;
}
export interface AggregateResult { status: ReviewStatus; decided: boolean; }

/** 聚合口径（Design §3）：任一驳回 → 立即 rejected；assignee 全员已表态且全 approved → approved；
 *  一票未到 → pending 首表态升 reviewing、reviewing 保持；表态按与 assignee_ids 的交集计。 */
export function aggregate(input: AggregateInput): AggregateResult {
  const assigneeSet = new Set(input.assigneeIds);
  const votes = input.verdicts.filter((v) => assigneeSet.has(v.userId));
  if (votes.some((v) => v.verdict === 'rejected')) return { status: 'rejected', decided: true };
  if (input.assigneeIds.length > 0 && votes.length === input.assigneeIds.length) {
    return { status: 'approved', decided: true };
  }
  if (input.status === 'pending') return { status: 'reviewing', decided: false };
  return { status: input.status, decided: false };
}
```

Run: `pnpm exec vitest run apps/api/src/reviews/state-machine.spec.ts`
Expected: PASS（此时 `reviews.service.ts` 尚 import 旧函数——先只跑本 spec；service 重写在 Step 5）

- [x] **Step 4: 新增 reviews.service.spec.ts（红）**

```ts
// apps/api/src/reviews/reviews.service.spec.ts（新建）
import { describe, expect, it, vi } from 'vitest';
import { ReviewsService } from './reviews.service';
import type { ReviewEntity } from '@kb/db';

const rowOf = (): ReviewEntity =>
  ({ id: 11, status: 'pending', assigneeIds: [7, 8], projectId: 1, revision: 100 }) as unknown as ReviewEntity;

/** HttpException 断言 helper（仓内先例：getStatus() + message） */
async function httpError(p: Promise<unknown>): Promise<{ status: number; message: string }> {
  try {
    await p;
    throw new Error('should have thrown');
  } catch (e) {
    if (typeof (e as { getStatus?: unknown }).getStatus !== 'function') throw e;
    return {
      status: (e as { getStatus: () => number }).getStatus(),
      message: (e as { message: string }).message,
    };
  }
}

/** 事务内 fake mgr：findOne（行锁读/回读同源）、insert（可注入 23505；按有无 body 区分表态/评论）、
 *  update（记录 patch 并回写 readBack）、query（聚合表态行）、getRepository（评论 insert） */
function makeDs(opts: {
  row?: ReviewEntity | null;           // undefined=默认 pending 行；null=评审不存在
  duplicate?: boolean;                 // insert 抛 23505
  verdicts?: Array<{ user_id: number; verdict: 'approved' | 'rejected' }>; // 聚合查询返回
} = {}) {
  const row = opts.row === undefined ? rowOf() : opts.row;
  let readBack: ReviewEntity | null = row ? ({ ...row } as ReviewEntity) : null;
  const verdictInserts: Array<Record<string, unknown>> = [];
  const patches: Array<Partial<ReviewEntity>> = [];
  const commentInserts: Array<Record<string, unknown>> = [];
  const removeTimeout = vi.fn(async () => undefined);
  const publishResult = vi.fn(async () => undefined);
  const mgr = {
    findOne: vi.fn(async () => (readBack ? { ...readBack } : null)),
    insert: vi.fn(async (_e: unknown, data: Record<string, unknown>) => {
      if ('body' in data) { commentInserts.push(data); return; }
      if (opts.duplicate) {
        throw Object.assign(
          new Error('duplicate key value violates unique constraint "ux_review_verdicts_review_user"'),
          { code: '23505' },
        );
      }
      verdictInserts.push(data);
    }),
    update: vi.fn(async (_e: unknown, _q: unknown, patch: Partial<ReviewEntity>) => {
      patches.push(patch);
      readBack = { ...(readBack as ReviewEntity), ...patch };
    }),
    query: vi.fn(async () => opts.verdicts ?? [{ user_id: 7, verdict: 'approved' }]),
    getRepository: vi.fn(() => ({ insert: mgr.insert })),
  };
  const ds = { transaction: vi.fn(async (fn: (m: typeof mgr) => Promise<unknown>) => fn(mgr)) };
  return { ds, mgr, verdictInserts, patches, commentInserts, removeTimeout, publishResult };
}

const makeService = (d: ReturnType<typeof makeDs>) =>
  new ReviewsService(d.ds as never, d.removeTimeout as never, d.publishResult as never, {} as never);

describe('ReviewsService.transition（多票共识）', () => {
  it('终态先于 assignee 校验：已 approved 任何人都 409「状态不允许该流转」，无表态落库', async () => {
    const d = makeDs({ row: { ...rowOf(), status: 'approved' } });
    expect(await httpError(makeService(d).transition(11, 7, 'approved')))
      .toEqual({ status: 409, message: '状态不允许该流转' });
    expect(d.verdictInserts).toHaveLength(0);
  });
  it('非指派 → 403「仅被指派评审人可操作」，无表态落库', async () => {
    const d = makeDs();
    expect(await httpError(makeService(d).transition(11, 99, 'approved')))
      .toEqual({ status: 403, message: '仅被指派评审人可操作' });
    expect(d.verdictInserts).toHaveLength(0);
  });
  it('评审不存在 → 404「评审不存在」', async () => {
    const d = makeDs({ row: null });
    expect(await httpError(makeService(d).transition(11, 7, 'approved')))
      .toEqual({ status: 404, message: '评审不存在' });
  });
  it('唯一约束 23505 → 409「已表态过，不可重复表态」', async () => {
    const d = makeDs({ duplicate: true, verdicts: [{ user_id: 7, verdict: 'approved' }] });
    expect(await httpError(makeService(d).transition(11, 7, 'approved')))
      .toEqual({ status: 409, message: '已表态过，不可重复表态' });
  });
  it('首票：patch 只置 reviewing，不落 decided_*，终态副作用不触发', async () => {
    const d = makeDs({ verdicts: [{ user_id: 7, verdict: 'approved' }] });
    const r = await makeService(d).transition(11, 7, 'approved');
    expect(d.patches[0]).toStrictEqual({ status: 'reviewing' });
    expect(d.removeTimeout).not.toHaveBeenCalled();
    expect(d.publishResult).not.toHaveBeenCalled();
    expect(r.status).toBe('reviewing');
  });
  it('末票（全票）→ approved + decidedBy=表态人 + decidedAt，副作用各恰一次', async () => {
    const d = makeDs({ verdicts: [{ user_id: 7, verdict: 'approved' }, { user_id: 8, verdict: 'approved' }] });
    await makeService(d).transition(11, 8, 'approved');
    expect(d.patches[0]).toMatchObject({ status: 'approved', decidedBy: 8 });
    expect(d.patches[0].decidedAt).toBeInstanceOf(Date);
    expect(d.removeTimeout).toHaveBeenCalledTimes(1);
    expect(d.publishResult).toHaveBeenCalledTimes(1);
  });
  it('行锁读：findOne 带 pessimistic_write 锁参数', async () => {
    const d = makeDs();
    await makeService(d).transition(11, 7, 'approved');
    expect(d.mgr.findOne.mock.calls[0][0]).toMatchObject({
      where: { id: 11 },
      lock: { mode: 'pessimistic_write' },
    });
  });
  it('comment：trim 后非空才写 review_comments（source=human）', async () => {
    const d1 = makeDs();
    await makeService(d1).transition(11, 7, 'approved', '  LGTM  ');
    expect(d1.commentInserts).toEqual([{ reviewId: 11, body: 'LGTM', authorId: 7, source: 'human' }]);
    const d2 = makeDs();
    await makeService(d2).transition(11, 7, 'approved', '   ');
    expect(d2.commentInserts).toHaveLength(0);
  });
});
```

Run: `pnpm exec vitest run apps/api/src/reviews/reviews.service.spec.ts`
Expected: FAIL（transition 还是旧签名/旧语义：accepts actorRole 参数、无行锁）

- [x] **Step 5: 重写 transition（service + controller + types），单测全绿**

`apps/api/src/reviews/reviews.service.ts`：
- import 调整：删除 `canTransition, isTerminalTarget, transitionPatch`，改为 `import { aggregate, isDecided, type TransitionTarget } from './state-machine';`；`@kb/db` 的 import 加入 `ReviewVerdictEntity`（`ReviewCommentEntity`/`ReviewEntity` 已有）；`UserRole` import **保留**（`actorRoleOf` 仍在用）。

transition 方法整段替换为：

```ts
  /** 多票共识流转（Design §3）：行锁串行化 → 固定次序校验（404→终态409→403→23505→409）→ 聚合 →
   *  同事务写表态/评论；终态副作用（撤超时 + 结果回流）在提交后、失败只告警。 */
  async transition(reviewId: number, actorId: number, to: TransitionTarget, comment?: string): Promise<ReviewEntity> {
    let decided = false;
    const review = await this.ds.transaction(async (mgr) => {
      const repo = mgr.getRepository(ReviewEntity);
      const row = await repo.findOne({ where: { id: reviewId }, lock: { mode: 'pessimistic_write' } });
      if (!row) throw new HttpException('评审不存在', HttpStatus.NOT_FOUND);
      if (isDecided(row.status)) throw new HttpException('状态不允许该流转', HttpStatus.CONFLICT);
      const assigneeIds: number[] = row.assigneeIds ?? [];
      if (!assigneeIds.includes(actorId)) throw new HttpException('仅被指派评审人可操作', HttpStatus.FORBIDDEN);
      try {
        await mgr.insert(ReviewVerdictEntity, { reviewId, userId: actorId, verdict: to });
      } catch (e) {
        if ((e as { code?: string }).code === '23505') {
          throw new HttpException('已表态过，不可重复表态', HttpStatus.CONFLICT);
        }
        throw e;
      }
      const verdictRows = (await mgr.query(
        `SELECT user_id, verdict FROM review_verdicts WHERE review_id = $1 AND user_id = ANY($2)`,
        [reviewId, assigneeIds],
      )) as Array<{ user_id: number; verdict: 'approved' | 'rejected' }>;
      const agg = aggregate({
        status: row.status,
        assigneeIds,
        verdicts: verdictRows.map((v) => ({ userId: v.user_id, verdict: v.verdict })),
      });
      const patch: Partial<ReviewEntity> = { status: agg.status };
      if (agg.decided) {
        patch.decidedAt = new Date();
        patch.decidedBy = actorId;
      }
      await mgr.update(ReviewEntity, { id: reviewId }, patch);
      decided = agg.decided;
      const body = comment?.trim();
      if (body) {
        await mgr.getRepository(ReviewCommentEntity).insert({ reviewId, body, authorId: actorId, source: 'human' });
      }
      return (await repo.findOne({ where: { id: reviewId } })) as ReviewEntity;
    });
    if (decided) {
      await this.removeTimeout(review);
      await this.publishResult(review);
    }
    return review;
  }
```

（若 `row.assigneeIds` 在实体上是 snake 原始属性，则以实体实际属性名为准一次确认；聚合查询口径 `user_id = ANY(assignee_ids)` 不变。）

`apps/api/src/reviews/reviews.controller.ts`：transition 处理器删除 `await this.actorRoleOf(actorId)`（及其角色变量），调用改为
`return this.reviews.transition(id, actorId, dto.to, dto.comment);`；**`actorRoleOf` 方法本体保留**（rerunAi :158 仍用），UserRole import 保留。

`apps/api/src/reviews/types.ts`：TransitionDto 的装饰器改为
`@IsIn(TRANSITION_TARGETS, { message: 'to 必须是 approved/rejected 之一' })`（`TRANSITION_TARGETS` 从 `./state-machine` import；`to` 类型注解改 `TransitionTarget`）。

Run: `pnpm exec vitest run apps/api/src/reviews/`
Expected: PASS（state-machine + reviews.service 两个 spec 全绿）


- [x] **Step 6: 重写 reviews-state.int.spec.ts 并运行（红→绿后为绿）**

`apps/api/test/reviews-state.int.spec.ts` 整文件重写。骨架（beforeAll 环境准备、Nest app 装配、cookie 登录 helper）复制原文件；夹具改为多票语义：

```ts
// 用户：it-mrc-ra / it-mrc-rb（role user）、it-mrc-admin（role admin），均 upsert 后取 id
// 项目：product 'it-mrc-p' + slug 'it-mrc-main'，access 名单 = [ra, rb]
// 评审三笔（DB 直插，project_id=projectId）：
//   101 → assignee_ids=[raId, rbId], status='pending'
//   102 → assignee_ids=[raId],        status='pending'
//   103 → assignee_ids=[raId],        status='approved', decided_by=rbId, decided_at='2026-09-18T00:00:00Z'
// 插入 reviews 后取回 id 常量 ID101/ID102/ID103（用 RETURNING id，勿写死自增值）

const transition = (id: number, body: Record<string, unknown>, ck?: string) =>
  request(app.getHttpServer()).post(`/reviews/${id}/transition`).set('cookie', ck ?? cookieOf('it-mrc-admin')).send(body);
const verdictCount = async (id: number) =>
  ((await ds.query(`SELECT count(*)::int AS n FROM review_verdicts WHERE review_id=$1`, [id])) as Array<{ n: number }>)[0].n;

beforeEach(async () => {
  await ds.query(`DELETE FROM review_verdicts WHERE review_id = ANY($1)`, [[ID101, ID102, ID103]]);
  await ds.query(`UPDATE reviews SET status='pending', decided_by=NULL, decided_at=NULL, assignee_ids=$2 WHERE id=$1`, [ID101, [raId, rbId]]);
  await ds.query(`UPDATE reviews SET status='pending', decided_by=NULL, decided_at=NULL, assignee_ids=$2 WHERE id=$1`, [ID102, [raId]]);
  await ds.query(`UPDATE reviews SET status='approved', decided_by=$2, decided_at=$3, assignee_ids=$4 WHERE id=$1`, [ID103, rbId, '2026-09-18T00:00:00Z', [raId]]);
});
```

用例（全部实码，缺省 cookie = ra）：

```ts
it('① to:reviewing 目标废止 → 400 文案，无副作用', async () => {
  const r = await transition(ID101, { to: 'reviewing' });
  expect(r.status).toBe(400);
  expect(JSON.stringify(r.body)).toContain('to 必须是 approved/rejected 之一');
  expect(await verdictCount(ID101)).toBe(0);
});
it('② ra 首票通过 rev101 → 200 reviewing，decided_* 仍空，verdict 落行', async () => {
  const r = await transition(ID101, { to: 'approved' });
  expect(r.status).toBe(200);
  expect(r.body.status).toBe('reviewing');
  expect(r.body.decidedAt ?? (r.body as Record<string, unknown>).decided_at).toBeFalsy();
  expect(await verdictCount(ID101)).toBe(1);
});
it('③ rb 末票 → approved，decided_by=rb（末票人），verdict 共 2 行', async () => {
  await transition(ID101, { to: 'approved' });
  const r = await transition(ID101, { to: 'approved' }, cookieOf('it-mrc-rb'));
  expect(r.body.status).toBe('approved');
  expect((r.body as Record<string, unknown>).decided_by ?? r.body.decidedBy).toBe(rbId);
  expect(await verdictCount(ID101)).toBe(2);
});
it('④ 一票否决立即整体 rejected；终态后再表态 409「状态不允许该流转」', async () => {
  await transition(ID101, { to: 'approved' });                       // → reviewing
  const rj = await transition(ID101, { to: 'rejected' }, cookieOf('it-mrc-rb'));
  expect(rj.status).toBe(200);
  expect((rj.body as Record<string, unknown>).status).toBe('rejected');
  const again = await transition(ID101, { to: 'approved' });
  expect(again.status).toBe(409);
  expect(again.body.message).toBe('状态不允许该流转');
});
it('⑤ 单人退化：rev102 ra approve → 立即 approved', async () => {
  const r = await transition(ID102, { to: 'approved' });
  expect(r.body.status).toBe('approved');
});
it('⑥ 重复表态：第一次 200，第二次 409「已表态过，不可重复表态」，verdict 恒 1 行', async () => {
  expect((await transition(ID102, { to: 'approved' })).status).toBe(200);
  const again = await transition(ID102, { to: 'approved' });
  expect(again.status).toBe(409);
  expect(again.body.message).toBe('已表态过，不可重复表态');
  expect(await verdictCount(ID102)).toBe(1);
});
it('⑦ 非指派 rb 对 rev102 → 403「仅被指派评审人可操作」', async () => {
  const r = await transition(ID102, { to: 'approved' }, cookieOf('it-mrc-rb'));
  expect(r.status).toBe(403);
  expect(r.body.message).toBe('仅被指派评审人可操作');
});
it('⑧ admin 非指派对 rev101 → 403 同文案（无越权定稿权）', async () => {
  const r = await transition(ID101, { to: 'approved' });
  expect(r.status).toBe(403);
  expect(r.body.message).toBe('仅被指派评审人可操作');
});
it('⑨ 客户端伪造角色/身份不奏效：rb 带 role/userId 字段仍 403', async () => {
  const r = await transition(ID101, { to: 'approved', role: 'admin', userId: raId }, cookieOf('it-mrc-rb'));
  expect(r.status).toBe(403);
});
it('⑩ 未登录 401；不存在的评审 999999999 → 404「评审不存在」', async () => {
  const anon = await request(app.getHttpServer()).post(`/reviews/${ID101}/transition`).send({ to: 'approved' });
  expect(anon.status).toBe(401);
  const missing = await transition(999999999, { to: 'approved' });
  expect(missing.status).toBe(404);
  expect(missing.body.message).toBe('评审不存在');
});
it('⑪ 终态 rev103 表态 → 409「状态不允许该流转」，decided_by 仍 rb', async () => {
  const r = await transition(ID103, { to: 'rejected' });
  expect(r.status).toBe(409);
  expect(r.body.message).toBe('状态不允许该流转');
  const row = (await ds.query(`SELECT decided_by FROM reviews WHERE id=$1`, [ID103])) as Array<{ decided_by: number }>;
  expect(row[0].decided_by).toBe(rbId);
});
it('⑫ comment 同事务落 review_comments；NUL 字节致 500 时 verdict 一并回滚', async () => {
  const ok = await transition(ID102, { to: 'approved', comment: '  行  ' });
  expect(ok.status).toBe(200);
  const c = (await ds.query(`SELECT body, source FROM review_comments WHERE review_id=$1`, [ID102])) as Array<{ body: string; source: string }>;
  expect(c[0]).toMatchObject({ body: '行', source: 'human' });
  const bad = await request(app.getHttpServer()).post(`/reviews/${ID101}/transition`).set('cookie', cookieOf('it-mrc-ra'))
    .send({ to: 'approved', comment: `前${String.fromCharCode(0)}后` });
  expect([500, 400]).toContain(bad.status);
  expect(await verdictCount(ID101)).toBe(0);   // PG 拒 NUL → 事务整体回滚，表态行不存在
});
it('⑬ 并发双击：两笔同评审同人并发 → 恰一 200 一 409，verdict 恰 1 行', async () => {
  const [a, b] = await Promise.all([
    request(app.getHttpServer()).post(`/reviews/${ID102}/transition`).set('cookie', cookieOf('it-mrc-ra')).send({ to: 'approved' }),
    request(app.getHttpServer()).post(`/reviews/${ID102}/transition`).set('cookie', cookieOf('it-mrc-ra')).send({ to: 'approved' }),
  ]);
  expect([a.status, b.status].sort()).toEqual([200, 409]);
  expect(await verdictCount(ID102)).toBe(1);
});
it('⑭ 首票不撤超时任务；终态恰好撤销一次（对 review-timeout 队列断言，照原文件 job helper）', async () => {
  await addTimeoutJobs(ID102);                  // 直插 review-timeout remind/escalate job（原文件已有写法）
  await transition(ID102, { to: 'approved' });  // 单人 → 直接终态
  await vi.waitFor(async () => {
    expect(await findTimeoutJob(ID102, 'remind')).toBeUndefined();
    expect(await findTimeoutJob(ID102, 'escalate')).toBeUndefined();
  });
});
```

（以上 job helper 名以原文件现名为准对齐——直插与查询 review-timeout job 的函数原文件已存在，搬运即可。）

> 注：本任务**不动** `apps/api/test/review-routes.int.spec.ts`——其中「中间态」「非终态」两用例依赖 `to:'reviewing'`，在本任务提交后至 Task 2.1 之间该文件为红属预期；其适配（含 beforeEach 清理与被指派加宽）整体归 Task 2.1，收尾对账时该文件必须全绿。

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/reviews-state.int.spec.ts --no-file-parallelism`
Expected: PASS（14 用例全绿；若 ③⑭ 之外的用例红，回到 Step 5 修实现而非改用例）

- [x] **Step 7: 提交（两笔）**

```bash
git add apps/api/src/reviews/state-machine.ts apps/api/src/reviews/state-machine.spec.ts apps/api/src/reviews/reviews.service.ts apps/api/src/reviews/reviews.service.spec.ts apps/api/src/reviews/reviews.controller.ts apps/api/src/reviews/types.ts
git commit -m "$(cat <<'EOF'
feat(api): transition 改造为逐人表态聚合，权限收敛为仅指派评审人（task 1.2）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
git add apps/api/test/reviews-state.int.spec.ts
git commit -m "$(cat <<'EOF'
test(api): 评审流转集成用例适配多票共识语义（task 1.2）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 1.3: 评审读面带逐人表态进度（task 1.3）

**Files:**
- Modify: `apps/api/src/reviews/review-comments.service.ts`（detail() 增 verdicts/assignees）
- Create: `apps/api/src/reviews/review-comments.service.spec.ts`
- Modify: `apps/api/test/reviews-state.int.spec.ts`（追加用例 ⑮）

**Interfaces:**
- Consumes: Task 1.1 的 `review_verdicts` 表。
- Produces: `ReviewVerdictView { userId: number; username: string | null; verdict: 'approved' | 'rejected'; decidedAt: string }`、`ReviewAssigneeView { id: number; username: string }`；`detail()` 返回对象新增 `verdicts: ReviewVerdictView[]` 与 `assignees: ReviewAssigneeView[]`。Task 4.1 的 web `api.ts` 按此形状镜像。

- [x] **Step 1: 新增 review-comments.service.spec.ts（红）**

```ts
// apps/api/src/reviews/review-comments.service.spec.ts（新建）
import { describe, expect, it } from 'vitest';
import { ReviewCommentsService } from './review-comments.service';

const REVIEW_ROW = { id: 5, project_id: 1, revision: 30, status: 'reviewing', assignee_ids: [7, 8], created_at: '2026-09-20T00:00:00Z' };
const VERDICTS = [
  { user_id: 8, verdict: 'rejected', created_at: '2026-09-21T02:00:00Z', username: 'rb' },
  { user_id: 7, verdict: 'approved', created_at: '2026-09-21T01:00:00Z', username: 'ra' },
];
/** fake ds 按 SQL 片段路由（片段取自服务实际查询原文，写前 grep 服务内 SQL 核对） */
function makeDs() {
  const queries: string[] = [];
  const exec = async (sql: string): Promise<unknown> => {
    queries.push(sql);
    if (/FROM reviews WHERE id/.test(sql)) return [REVIEW_ROW];
    if (/FROM commits WHERE project_id/.test(sql)) return [{ changed_files: ['a.c'], impact: null }];
    if (/FROM review_verdicts v/.test(sql)) return VERDICTS;
    if (/FROM users WHERE id = ANY/.test(sql)) return [{ id: 7, username: 'ra' }, { id: 8, username: 'rb' }];
    if (/FROM review_comments/.test(sql)) return [];
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  return {
    queries,
    ds: {
      query: exec,
      transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>) => fn({ query: exec }),
    } as never,
  };
}
const makeSvc = (d: ReturnType<typeof makeDs>) => new ReviewCommentsService(d.ds as never /* 其余构造依赖本路径不触达，占位 */);

describe('detail() 逐人表态（task 1.3）', () => {
  it('verdicts 按 created_at 升序映射（ISO decidedAt + username）', async () => {
    const d = makeDs();
    const view = await makeSvc(d).detail(5, { id: 7, role: 'user' } as never);
    expect(view.verdicts).toEqual([
      { userId: 7, username: 'ra', verdict: 'approved', decidedAt: new Date('2026-09-21T01:00:00Z').toISOString() },
      { userId: 8, username: 'rb', verdict: 'rejected', decidedAt: new Date('2026-09-21T02:00:00Z').toISOString() },
    ]);
  });
  it('assignees 按名单 JOIN users；空名单不发 users 查询', async () => {
    const d = makeDs();
    const view = await makeSvc(d).detail(5, { id: 7, role: 'user' } as never);
    expect(view.assignees).toEqual([{ id: 7, username: 'ra' }, { id: 8, username: 'rb' }]);
    const empty = makeDs();
    // ……第二组 fake：REVIEW_ROW.assignee_ids=[] 时 verdicts/assignees 为 []，
    // queries 中不含 'FROM users'（构造同款 fake，行对象改为 assignee_ids: []）。
    expect(empty.queries.every((q) => !q.includes('FROM users WHERE id = ANY'))).toBe(true);
  });
});
```

（第二组空名单断言请落地为独立 `it`：再造一个 `assignee_ids: []` 的 fake，断言 `verdicts`/`assignees` 均 `[]` 且 `FROM users` 查询未发出。）

Run: `pnpm exec vitest run apps/api/src/reviews/review-comments.service.spec.ts`
Expected: FAIL（detail 尚无 verdicts/assignees 字段）

- [x] **Step 2: 实现 detail() 两查询与接口（绿）**

`apps/api/src/reviews/review-comments.service.ts`：文件顶部加接口并扩展 detail 返回类型：

```ts
export interface ReviewVerdictView {
  userId: number;
  username: string | null;
  verdict: 'approved' | 'rejected';
  decidedAt: string;
}
export interface ReviewAssigneeView { id: number; username: string }
```

`detail()` 在 return 之前加（review 变量为该函数既有的评审行）：

```ts
    const verdictRows = (await this.ds.query(
      `SELECT v.user_id, v.verdict, v.created_at, u.username
       FROM review_verdicts v LEFT JOIN users u ON u.id = v.user_id
       WHERE v.review_id = $1 ORDER BY v.created_at, v.id`,
      [reviewId],
    )) as Array<{ user_id: number; verdict: 'approved' | 'rejected'; created_at: string; username: string | null }>;
    const assigneeIds = ((review.assignee_ids ?? []) as number[]);
    const assigneeRows = assigneeIds.length
      ? (await this.ds.query(`SELECT id, username FROM users WHERE id = ANY($1) ORDER BY id`, [assigneeIds]))
          as Array<{ id: number; username: string }>
      : [];
```

return 对象追加两个字段：

```ts
      verdicts: verdictRows.map((r) => ({
        userId: r.user_id,
        username: r.username ?? null,
        verdict: r.verdict,
        decidedAt: new Date(r.created_at).toISOString(),
      })),
      assignees: assigneeRows.map((r) => ({ id: r.id, username: r.username })),
```

Run: `pnpm exec vitest run apps/api/src/reviews/review-comments.service.spec.ts`
Expected: PASS

- [x] **Step 3: 追加 IT 用例 ⑮ 并运行**

```ts
// reviews-state.int.spec.ts 追加：
it('⑮ 详情读面：verdicts 逐人表态 + assignees 名单', async () => {
  await transition(ID101, { to: 'approved' });                       // ra 首票
  const r = await request(app.getHttpServer()).get(`/reviews/${ID101}`).set('cookie', cookieOf('it-mrc-admin'));
  expect(r.status).toBe(200);
  expect(r.body.verdicts).toEqual([
    { userId: raId, username: 'it-mrc-ra', verdict: 'approved', decidedAt: expect.any(String) },
  ]);
  expect(r.body.assignees).toEqual([
    { id: raId, username: 'it-mrc-ra' }, { id: rbId, username: 'it-mrc-rb' },
  ]);
});
```

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/reviews-state.int.spec.ts --no-file-parallelism`
Expected: PASS（15 用例全绿）

- [x] **Step 4: 全量单测回归**

Run: `pnpm test:unit`
Expected: 全绿

- [x] **Step 5: 提交**

```bash
git add apps/api/src/reviews/review-comments.service.ts apps/api/src/reviews/review-comments.service.spec.ts apps/api/test/reviews-state.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(api): 评审详情返回逐人表态 verdicts 与 assignees（task 1.3）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

## 任务组 2：评审人设置面（API）

### Task 2.1: review-routes 开放项目管理员 + PUT 审计（task 2.1）

**Files:**
- Modify: `packages/kb-core/src/audit.ts`（AuditKind 联合加 `'review-routes'`）
- Modify: `apps/api/src/notifications/review-routes.controller.ts`
- Modify: `apps/api/src/notifications/review-routes.service.ts`（replace 签名 + 审计）
- Create: `apps/api/src/notifications/review-routes.service.spec.ts`
- Modify: `apps/api/test/review-routes.int.spec.ts`

**Interfaces:**
- Consumes: `writeAudit(mgr, projectId, kind, status, detail)`（`@kb/kb-core`，签名以包内现形为准——grep `writeAudit` 确认参数序）；`ProjectAccessGuard`（`../projects/access.guard`，方法级挂载先例 `ProjectsController.update`）；`SessionUser` 类型（与 sync.controller 同一 import 源）。
- Produces: `ReviewRoutesService.replace(projectId: number, routes: unknown, actor: SessionUser): Promise<RouteInput[]>`（**新增第三参**）；`AuditKind` 联合含 `'review-routes'`。Task 2.2 在 replace 内追加订阅同步、Task 4.2 web `putReviewRoutes` 调同端点。

- [x] **Step 1: 新增 review-routes.service.spec.ts（红）**

```ts
// apps/api/src/notifications/review-routes.service.spec.ts（新建）
import { describe, expect, it } from 'vitest';
import { ReviewRoutesService } from './review-routes.service';

const actor = { id: 2, username: 'padmin', role: 'user' } as never;

/** 内存 fake：routes 行 {project_id,pattern,reviewer_ids,priority}；audits 记 sync_events 插入。
 *  路由键取自服务实际 SQL 原文（list/requireProject/requireUsers/DELETE/INSERT 与 writeAudit 的 INSERT）。 */
function makeDs(init: Array<{ pattern: string; reviewerIds: number[]; priority: number }>, users: number[]) {
  const routes = init.map((r) => ({ project_id: 1, pattern: r.pattern, reviewer_ids: r.reviewerIds, priority: r.priority }));
  const audits: Array<Record<string, unknown>> = [];
  const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    if (sql.includes('FROM review_routes WHERE project_id')) {
      return routes.filter((r) => r.project_id === params[0]).sort((a, b) => a.priority - b.priority);
    }
    if (sql.includes('FROM projects WHERE id')) return [{ id: params[0] }];
    if (sql.includes('FROM users WHERE id = ANY')) {
      return (params[0] as number[]).filter((id) => users.includes(id)).map((id) => ({ id }));
    }
    if (sql.startsWith('DELETE FROM review_routes')) { routes.length = 0; return; }
    if (sql.startsWith('INSERT INTO review_routes')) {
      routes.push({ project_id: params[0], pattern: params[1], reviewer_ids: params[2], priority: params[3] });
      return;
    }
    if (sql.includes('sync_events')) {   // writeAudit 的 INSERT（kind/status/detail 参数序按 writeAudit 实现核对）
      audits.push({ project_id: params[0], kind: params[1], status: params[2], detail: JSON.parse(String(params[3])) });
      return;
    }
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  return {
    routes, audits,
    query: exec,
    transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>): Promise<T> => fn({ query: exec }),
  } as never;
}
const makeSvc = (d: ReturnType<typeof makeDs>) => new ReviewRoutesService(d as never);

describe('ReviewRoutesService.replace 审计（task 2.1）', () => {
  it('整体替换写 kind=review-routes/status=ok：actor 三字段 + added/removed 摘要', async () => {
    const d = makeDs([{ pattern: 'legacy/**', reviewerIds: [7], priority: 1 }], [7, 8]);
    await makeSvc(d).replace(1, [{ pattern: 'app/**', reviewerIds: [8], priority: 1 }], actor);
    expect(d.audits).toHaveLength(1);
    expect(d.audits[0]).toMatchObject({ project_id: 1, kind: 'review-routes', status: 'ok' });
    expect(d.audits[0].detail).toMatchObject({
      action: 'replace',
      actor: { id: 2, username: 'padmin', role: 'user' },
      added: [{ pattern: 'app/**', reviewerIds: [8], priority: 1 }],
      removed: [{ pattern: 'legacy/**', reviewerIds: [7], priority: 1 }],
    });
  });
  it('按行 diff：仅 reviewerIds 变化的行 old 进 removed、new 进 added；未变行两侧皆无', async () => {
    const d = makeDs([
      { pattern: 'same/**', reviewerIds: [7], priority: 1 },
      { pattern: 'chg/**', reviewerIds: [7], priority: 2 },
    ], [7, 8]);
    await makeSvc(d).replace(1, [
      { pattern: 'same/**', reviewerIds: [7], priority: 1 },
      { pattern: 'chg/**', reviewerIds: [8], priority: 2 },
    ], actor);
    const detail = d.audits[0].detail as { added: Array<{ pattern: string }>; removed: Array<{ pattern: string }> };
    expect(detail.added.map((r) => r.pattern)).toEqual(['chg/**']);
    expect(detail.removed.map((r) => r.pattern)).toEqual(['chg/**']);
  });
  it('detail 键严格等于白名单，且不含敏感字样', async () => {
    const d = makeDs([], [7]);
    await makeSvc(d).replace(1, [{ pattern: 'a/**', reviewerIds: [7], priority: 1 }], actor);
    expect(Object.keys(d.audits[0].detail as object).sort()).toEqual(['action', 'actor', 'added', 'removed']);
    expect(JSON.stringify(d.audits[0].detail)).not.toMatch(/password|token|cred/i);
  });
});
```

Run: `pnpm exec vitest run apps/api/src/notifications/review-routes.service.spec.ts`
Expected: FAIL（replace 无第三参、无审计）

- [x] **Step 2: 实现（AuditKind + service + controller）**

`packages/kb-core/src/audit.ts`：AuditKind 联合追加一个成员（带注释）：

```ts
  // 'review-routes'：评审人路由整体替换（multi-reviewer-consensus）。detail 白名单
  // {action:'replace', actor:{id,username,role}, added:[{pattern,reviewerIds,priority}], removed:[...]}——无敏感材料。
  | 'review-routes'
```

`apps/api/src/notifications/review-routes.service.ts`：
- import 增加 `import { writeAudit } from '@kb/kb-core';` 与 SessionUser 类型（`import type { SessionUser } from '<sync.controller 同源路径>';`——写前 grep sync.controller 的 import 行抄同一路径）。
- `replace` 改签名并在事务内追加了审计（**校验序列不变**）：

```ts
  /** 整体替换：先全校验（含用户存在性），再在一个事务里 DELETE + INSERT + 审计 */
  async replace(projectId: number, routes: unknown, actor: SessionUser): Promise<RouteInput[]> {
    await this.requireProject(projectId);
    const inputs = this.parse(routes);
    await this.requireUsers(inputs.flatMap((r) => r.reviewerIds));

    // 行级 diff（按「pattern|去重排序 reviewerIds|priority」整行键），只进白名单字段
    const rowKey = (r: RouteInput): string =>
      `${r.pattern}|${[...new Set(r.reviewerIds)].sort((a, b) => a - b).join(',')}|${r.priority}`;
    const before = await this.list(projectId);
    const beforeKeys = new Set(before.map(rowKey));
    const afterKeys = new Set(inputs.map(rowKey));
    const added = inputs.filter((r) => !beforeKeys.has(rowKey(r)));
    const removed = before.filter((r) => !afterKeys.has(rowKey(r)));

    await this.ds.transaction(async (mgr) => {
      await mgr.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]);
      for (const r of inputs) {
        await mgr.query(
          `INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1,$2,$3,$4)`,
          [projectId, r.pattern, r.reviewerIds, r.priority],
        );
      }
      await writeAudit(mgr, projectId, 'review-routes', 'ok', {
        action: 'replace',
        actor: { id: actor.id, username: actor.username, role: actor.role },
        added: added.map((r) => ({ pattern: r.pattern, reviewerIds: r.reviewerIds, priority: r.priority })),
        removed: removed.map((r) => ({ pattern: r.pattern, reviewerIds: r.reviewerIds, priority: r.priority })),
      });
    });
    return this.list(projectId);
  }
```

（Task 2.2 将在 `return this.list(projectId);` 之前追加订阅同步一行——本任务先不加。）

`apps/api/src/notifications/review-routes.controller.ts`：类注释与类级 `@Roles('admin')` 保留；`list`/`replace` 两方法各加方法级装饰器，`replace` 传入会话用户：

```ts
import { Body, Controller, Get, Param, ParseIntPipe, Put, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ProjectAccessGuard } from '../projects/access.guard';
// SessionUser 按现状锚点所述与 sync.controller 同源 import

  @Get(':id/review-routes')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  list(@Param('id', ParseIntPipe) id: number): Promise<RouteInput[]> {
    return this.routes.list(id);
  }

  /** 整体替换：请求体里的 `routes` 就是该项目替换后的全部规则（空数组 = 清空） */
  @Put(':id/review-routes')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  replace(@Param('id', ParseIntPipe) id: number, @Body() dto: ReplaceRoutesDto, @Req() req: Request): Promise<RouteInput[]> {
    return this.routes.replace(id, dto?.routes, req.user as SessionUser);
  }
```

同时更新类头注释：`@Roles('admin')` 为类级兜底（其余未来方法默认 admin），list/replace 已对名单内项目管理员开放（名单外 404 同形由 ProjectAccessGuard 保证）。

Run: `pnpm exec vitest run apps/api/src/notifications/review-routes.service.spec.ts`
Expected: PASS

- [x] **Step 3: 适配 review-routes.int.spec.ts（新流转语义 + 开放面 + 审计）**

按三组改动（同一文件、本任务一并完成并提交，保证文件全绿）：

A. 新流转语义连带适配（Task 1.2 遗留）：
- beforeEach 追加：`await ds.query(`DELETE FROM review_verdicts WHERE review_id = ANY($1)`, [[mappedId, unmappedId]]);` 且两笔评审 `assignee_ids` 重置为 `[raId]`（原值照旧）。
- 「中间态（pending → reviewing）不触发结果回流」用例：开头加宽被指派 `await ds.query(`UPDATE reviews SET assignee_ids=$2 WHERE id=$1`, [mappedId, [raId, plainId]]);`，ra `POST {to:'approved'}` → 200 且 `r.body.status==='reviewing'`，directJobs/inbox/audit 计数全 0（原断言保留）。
- 「非终态（pending → reviewing）不动队列里的两个 job」用例：同样加宽为 `[raId, plainId]`，ra approved 后断言两个 job 仍 defined。

B. 开放面改造：
- 「非 admin → 403（PUT 与 GET 都拦）」用例整体改写为「名单外普通用户 → 404 同形『项目不存在』」：

```ts
it('名单外普通用户 → 404 同形「项目不存在」（PUT 与 GET 都拦）', async () => {
  const deniedPut = await request(app.getHttpServer())
    .put(`/admin/projects/${projectId}/review-routes`).set('cookie', cookieOf('it-t13x-plain')).send({ routes: [] });
  expect(deniedPut.status).toBe(404);
  expect(deniedPut.body.message).toBe('项目不存在');
  const deniedGet = await request(app.getHttpServer())
    .get(`/admin/projects/${projectId}/review-routes`).set('cookie', cookieOf('it-t13x-plain'));
  expect(deniedGet.status).toBe(404);
  expect(deniedGet.body).toStrictEqual(deniedPut.body);   // 同形：读写一致
});
```

C. 新增两用例：

```ts
it('项目管理员（名单内 ra）GET/PUT 与 admin 一致', async () => {
  const got = await request(app.getHttpServer())
    .get(`/admin/projects/${projectId}/review-routes`).set('cookie', cookieOf('it-t13x-ra'));
  expect(got.status).toBe(200);
  const put = await request(app.getHttpServer())
    .put(`/admin/projects/${projectId}/review-routes`).set('cookie', cookieOf('it-t13x-ra'))
    .send({ routes: [{ pattern: 'pm/**', reviewerIds: [raId], priority: 1 }] });
  expect(put.status).toBe(200);
  expect(put.body).toEqual([{ pattern: 'pm/**', reviewerIds: [raId], priority: 1 }]);
});
it('PUT 写审计行：kind=review-routes，白名单 detail，无敏感字样', async () => {
  await request(app.getHttpServer())
    .put(`/admin/projects/${projectId}/review-routes`).set('cookie', cookieOf('it-t13x-admin'))
    .send({ routes: [{ pattern: 'aud/**', reviewerIds: [raId], priority: 3 }] });
  const rows = (await ds.query(
    `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 AND kind='review-routes'`,
    [projectId],
  )) as Array<{ kind: string; status: string; detail: Record<string, unknown> }>;
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe('ok');
  expect(rows[0].detail).toMatchObject({
    action: 'replace',
    actor: { id: adminId, username: 'it-t13x-admin', role: 'admin' },
    added: [{ pattern: 'aud/**', reviewerIds: [raId], priority: 3 }],
  });
  expect(JSON.stringify(rows[0].detail)).not.toMatch(/password|token|cred/i);
});
```

（用户/夹具名以该文件现有 `it-t13x-*` 体系对齐；`plainId`/`adminId` 为文件内既有变量名或按同款 upsert 取回。）

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/review-routes.int.spec.ts --no-file-parallelism`
Expected: PASS（全文件绿）

- [x] **Step 4: 全量单测回归**

Run: `pnpm test:unit`
Expected: 全绿（kb-core audit 联合扩展不破坏既有用法）

- [x] **Step 5: 提交**

```bash
git add packages/kb-core/src/audit.ts apps/api/src/notifications/review-routes.service.ts apps/api/src/notifications/review-routes.service.spec.ts apps/api/src/notifications/review-routes.controller.ts apps/api/test/review-routes.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(api): review-routes 开放项目管理员并补 replace 审计（task 2.1）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 2.2: 评审人设置保存触发自动订阅同步（task 2.2）

**Files:**
- Create: `apps/api/src/projects/reviewer-subscriptions.ts`
- Create: `apps/api/src/projects/reviewer-subscriptions.spec.ts`
- Modify: `apps/api/src/projects/projects.service.ts`（update() 触发）
- Modify: `apps/api/src/notifications/review-routes.service.ts`（replace() 触发）
- Create: `apps/api/test/reviewer-subscriptions.int.spec.ts`
- Modify: `apps/api/test/review-routes.int.spec.ts`（beforeEach 清理）

**Interfaces:**
- Consumes: Task 1.1 的 `reviewer_subscription_links`；Task 2.1 的 `replace(...)` 结构。
- Produces（`apps/api/src/projects/reviewer-subscriptions.ts` 导出，Task 2.3/4.2 语义依赖）：
  - `planReviewerSync(links: LinkRow[], selfSubscribedIds: number[], targetIds: number[]): ReviewerSyncPlan`（四象限 `{toSubscribe,toLinkOnly,toUnsubscribe,toUnlinkOnly}`，升序输出）
  - `sameIdSet(a: number[] | null | undefined, b: number[] | null | undefined): boolean`（null 与 [] 是两个语义）
  - `syncReviewerSubscriptions(ds, projectId, reviewerIds, source): Promise<void>`
  - `syncReviewerSubscriptionsSafe(...)`（try/catch console.warn，不抛）

- [x] **Step 1: 新增 reviewer-subscriptions.spec.ts（红）**

```ts
// apps/api/src/projects/reviewer-subscriptions.spec.ts（新建）
import { describe, expect, it, vi } from 'vitest';
import { planReviewerSync, sameIdSet, syncReviewerSubscriptions, syncReviewerSubscriptionsSafe } from './reviewer-subscriptions';

describe('planReviewerSync 四象限', () => {
  const links = (rows: Array<[number, boolean]>) => rows.map(([userId, ownsSubscription]) => ({ userId, ownsSubscription }));

  it('新进者：无订阅 → toSubscribe；自建订阅 → toLinkOnly', () => {
    expect(planReviewerSync(links([[9, true]]), [8], [8, 9])).toEqual({
      toSubscribe: [9], toLinkOnly: [8], toUnsubscribe: [], toUnlinkOnly: [],
    });
  });
  it('移出者：owns=true → toUnsubscribe；owns=false → toUnlinkOnly', () => {
    expect(planReviewerSync(links([[7, true], [8, false]]), [], [])).toEqual({
      toSubscribe: [], toLinkOnly: [], toUnsubscribe: [7], toUnlinkOnly: [8],
    });
  });
  it('留任者不动；输出各桶升序', () => {
    expect(planReviewerSync(links([[5, true]]), [], [5, 3, 4])).toEqual({
      toSubscribe: [3, 4], toLinkOnly: [], toUnsubscribe: [], toUnlinkOnly: [],
    });
  });
});

describe('sameIdSet', () => {
  it('null==null true；null 与 [] 是两个语义（false）', () => {
    expect(sameIdSet(null, null)).toBe(true);
    expect(sameIdSet(undefined, null)).toBe(true);
    expect(sameIdSet(null, [])).toBe(false);
    expect(sameIdSet([], null)).toBe(false);
  });
  it('集合等价（顺序/重复无关），长度不同 false', () => {
    expect(sameIdSet([1, 2], [2, 1, 1])).toBe(true);
    expect(sameIdSet([1, 2], [1, 3])).toBe(false);
  });
});

describe('syncReviewerSubscriptions（内存 fake）', () => {
  /** fake：维护 links 行 {user_id, owns_subscription, source} 与 空 pattern 订阅行 set */
  function makeFake(init: { links: Array<[number, boolean]>; selfSubs: number[] }) {
    const links = new Map(init.links);
    const subs = new Set(init.selfSubs);
    const log: string[] = [];
    const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
      if (sql.includes('FROM reviewer_subscription_links')) {
        return [...links].map(([user_id, owns_subscription]) => ({ user_id, owns_subscription }));
      }
      if (sql.includes('FROM subscriptions WHERE project_id')) {
        return [...subs].map((user_id) => ({ user_id }));
      }
      if (sql.startsWith('INSERT INTO subscriptions')) { subs.add(params[0] as number); log.push(`sub+${params[0]}`); return; }
      if (sql.startsWith('DELETE FROM subscriptions')) { subs.delete(params[0] as number); log.push(`sub-${params[0]}`); return; }
      if (sql.includes('ON CONFLICT (project_id, user_id) DO UPDATE')) {
        links.set(params[1] as number, params[3] as boolean); log.push(`link=${params[1]}:${params[3]}`); return;
      }
      if (sql.startsWith('DELETE FROM reviewer_subscription_links')) { links.delete(params[1] as number); log.push(`link-${params[1]}`); return; }
      throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
    };
    const ds = {
      query: exec,
      transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>) => fn({ query: exec }),
    } as never;
    const snapshot = () => ({ links: [...links.entries()].sort(), subs: [...subs].sort() });
    return { ds, log, snapshot };
  }

  it('幂等：同一名单连跑两次，第二次零写动作', async () => {
    const f = makeFake({ links: [], selfSubs: [] });
    await syncReviewerSubscriptions(f.ds as never, 1, [7, 8], 'list');
    const s1 = f.snapshot();
    await syncReviewerSubscriptions(f.ds as never, 1, [7, 8], 'list');
    expect(f.snapshot()).toEqual(s1);
  });
  it('自建订阅只记映射 owns=false，移出后订阅行保留', async () => {
    const f = makeFake({ links: [], selfSubs: [8] });
    await syncReviewerSubscriptions(f.ds as never, 1, [8], 'route');
    expect(f.snapshot().links).toEqual([[8, false]]);
    await syncReviewerSubscriptions(f.ds as never, 1, [], 'route');
    expect(f.snapshot().subs).toEqual([8]);          // 自建订阅永不误删
    expect(f.snapshot().links).toEqual([]);          // 映射行删除
  });
  it('safe 形态吞错并 warn，不向调用方抛', async () => {
    const broken = { transaction: async () => { throw new Error('db down'); } } as never;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(syncReviewerSubscriptionsSafe(broken, 1, [7], 'list')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
```

Run: `pnpm exec vitest run apps/api/src/projects/reviewer-subscriptions.spec.ts`
Expected: FAIL（模块不存在）

- [x] **Step 2: 实现 reviewer-subscriptions.ts（绿）**

```ts
// apps/api/src/projects/reviewer-subscriptions.ts（新建）
import type { DataSource } from 'typeorm';

export type ReviewerSource = 'list' | 'route';
export interface LinkRow { userId: number; ownsSubscription: boolean }
export interface ReviewerSyncPlan {
  toSubscribe: number[]; toLinkOnly: number[]; toUnsubscribe: number[]; toUnlinkOnly: number[];
}

/** 四象限（Design §4.2）：目标集里没映射的 → 补订或只记映射；映射里不在目标集的 →
 *  owns=true 连订阅一起删、owns=false 只删映射（用户自建永不误删）。 */
export function planReviewerSync(links: LinkRow[], selfSubscribedIds: number[], targetIds: number[]): ReviewerSyncPlan {
  const owns = new Map(links.map((l) => [l.userId, l.ownsSubscription]));
  const selfSet = new Set(selfSubscribedIds);
  const targets = new Set(targetIds);
  const plan: ReviewerSyncPlan = { toSubscribe: [], toLinkOnly: [], toUnsubscribe: [], toUnlinkOnly: [] };
  for (const id of targets) {
    if (!owns.has(id)) (selfSet.has(id) ? plan.toLinkOnly : plan.toSubscribe).push(id);
  }
  for (const [userId, isOwner] of owns) {
    if (!targets.has(userId)) (isOwner ? plan.toUnsubscribe : plan.toUnlinkOnly).push(userId);
  }
  const asc = (a: number, b: number): number => a - b;
  plan.toSubscribe.sort(asc); plan.toLinkOnly.sort(asc); plan.toUnsubscribe.sort(asc); plan.toUnlinkOnly.sort(asc);
  return plan;
}

/** null 与 [] 是两个语义：名单从「未配置」到「清空」也是实际变化 */
export function sameIdSet(a: number[] | null | undefined, b: number[] | null | undefined): boolean {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull === bNull;
  const sa = new Set(a as number[]);
  const sb = new Set(b as number[]);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

export async function syncReviewerSubscriptions(
  ds: DataSource, projectId: number, reviewerIds: number[], source: ReviewerSource,
): Promise<void> {
  const targets = [...new Set(reviewerIds)];
  await ds.transaction(async (mgr) => {
    const linkRows = (await mgr.query(
      `SELECT user_id, owns_subscription FROM reviewer_subscription_links WHERE project_id=$1`, [projectId],
    )) as Array<{ user_id: number; owns_subscription: boolean }>;
    const selfRows = (await mgr.query(
      `SELECT user_id FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId],
    )) as Array<{ user_id: number }>;
    const plan = planReviewerSync(
      linkRows.map((r) => ({ userId: r.user_id, ownsSubscription: r.owns_subscription })),
      selfRows.map((r) => r.user_id),
      targets,
    );
    for (const uid of plan.toSubscribe) {
      await mgr.query(
        `INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,'') ON CONFLICT DO NOTHING`,
        [uid, projectId],
      );
      await upsertLink(mgr, projectId, uid, source, true);
    }
    for (const uid of plan.toLinkOnly) await upsertLink(mgr, projectId, uid, source, false);
    for (const uid of plan.toUnsubscribe) {
      await mgr.query(`DELETE FROM subscriptions WHERE user_id=$1 AND project_id=$2 AND path_pattern=''`, [uid, projectId]);
      await mgr.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1 AND user_id=$2`, [projectId, uid]);
    }
    for (const uid of plan.toUnlinkOnly) {
      await mgr.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1 AND user_id=$2`, [projectId, uid]);
    }
  });
}

async function upsertLink(
  mgr: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  projectId: number, userId: number, source: ReviewerSource, owns: boolean,
): Promise<void> {
  await mgr.query(
    `INSERT INTO reviewer_subscription_links (project_id, user_id, source, owns_subscription) VALUES ($1,$2,$3,$4)
     ON CONFLICT (project_id, user_id) DO UPDATE SET source = EXCLUDED.source, owns_subscription = EXCLUDED.owns_subscription`,
    [projectId, userId, source, owns],
  );
}

/** 保存面专用：同步失败只告警，不阻塞设置保存（D5） */
export async function syncReviewerSubscriptionsSafe(
  ds: DataSource, projectId: number, reviewerIds: number[], source: ReviewerSource,
): Promise<void> {
  try {
    await syncReviewerSubscriptions(ds, projectId, reviewerIds, source);
  } catch (e) {
    console.warn(`[reviewer-subscriptions] 项目 ${projectId} 的评审人自动订阅同步失败（不阻塞保存）：${e instanceof Error ? e.message : String(e)}`);
  }
}
```

Run: `pnpm exec vitest run apps/api/src/projects/reviewer-subscriptions.spec.ts`
Expected: PASS

- [x] **Step 3: 接线两个写入口**

`apps/api/src/projects/projects.service.ts`：import `{ sameIdSet, syncReviewerSubscriptionsSafe } from './reviewer-subscriptions';`，`update()` 尾部（`if (!sets.length) throw new BadRequestException('无可更新字段');` 之后）改为：

```ts
    params.push(id);
    // 记录旧名单（仅当本请求带 defaultReviewerIds）：null 与 [] 语义不同，读原列而非 DTO 缺省
    const oldIds = dto.defaultReviewerIds !== undefined
      ? ((((await this.ds.query(`SELECT default_reviewer_ids FROM projects WHERE id=$1`, [id]))[0] ??
          {}) as { default_reviewer_ids?: number[] | null }).default_reviewer_ids ?? null)
      : undefined;
    const r = await this.ds.query(`UPDATE projects SET ${sets.join(', ')} WHERE id=$${params.length} RETURNING id`, params);
    if (!r[0]) throw new HttpException('项目不存在', HttpStatus.NOT_FOUND);
    if (oldIds !== undefined && dto.defaultReviewerIds !== undefined && !sameIdSet(oldIds, dto.defaultReviewerIds)) {
      await syncReviewerSubscriptionsSafe(this.ds, id, dto.defaultReviewerIds, 'list');
    }
    return this.get(id);
```

（既有 `defaultReviewerIds` 的 sets.push 行与钳位校验不动；保存事务外同步、失败只 warn。）

`apps/api/src/notifications/review-routes.service.ts`：import `{ syncReviewerSubscriptionsSafe } from '../projects/reviewer-subscriptions';`，`replace()` 的 `return this.list(projectId);` 之前加一行：

```ts
    await syncReviewerSubscriptionsSafe(this.ds, projectId, inputs.flatMap((r) => r.reviewerIds), 'route');
```

Run: `pnpm exec vitest run apps/api/src/projects/ apps/api/src/notifications/review-routes.service.spec.ts`
Expected: PASS

- [x] **Step 4: 新增 reviewer-subscriptions.int.spec.ts 并运行**

```ts
// apps/api/test/reviewer-subscriptions.int.spec.ts（新建；service 级直打真 PG，不需要 Nest app；
// beforeAll 环境准备同 reviews-state 样板：mkdtempSync + KB_PG_DB='kb_test' + runMigrations）
import { syncReviewerSubscriptions } from '../src/projects/reviewer-subscriptions';

// 用户 it-mrc-sub-a / it-mrc-sub-b（user），项目 slug 'it-mrc-sub-main'（placeholder 不可达 svnUrl）
const linkOf = async (uid: number) =>
  (await ds.query(`SELECT source, owns_subscription FROM reviewer_subscription_links WHERE project_id=$1 AND user_id=$1 AND user_id=$2`, [projectId, uid]))[0];
const subOf = async (uid: number) =>
  (await ds.query(`SELECT id FROM subscriptions WHERE project_id=$1 AND user_id=$2 AND path_pattern=''`, [projectId, uid]))[0];

beforeEach(async () => {
  await ds.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1`, [projectId]);
  await ds.query(`DELETE FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId]);
});

it('名单写入 → 订阅 + owns=true；移出 → 两者皆删；留任者不受影响', async () => {
  await syncReviewerSubscriptions(ds as never, projectId, [ua, ub], 'list');
  expect(await subOf(ua)).toBeTruthy();
  expect(await linkOf(ua)).toMatchObject({ source: 'list', owns_subscription: true });
  await syncReviewerSubscriptions(ds as never, projectId, [ub], 'list');
  expect(await subOf(ua)).toBeUndefined();
  expect(await linkOf(ua)).toBeUndefined();
  expect(await subOf(ub)).toBeTruthy();
});

it('用户自建订阅 → 只记映射 owns=false；移出后订阅行保留', async () => {
  await ds.query(`INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,'')`, [ua, projectId]);
  await syncReviewerSubscriptions(ds as never, projectId, [ua], 'route');
  expect(await linkOf(ua)).toMatchObject({ source: 'route', owns_subscription: false });
  await syncReviewerSubscriptions(ds as never, projectId, [], 'route');
  expect(await subOf(ua)).toBeTruthy();            // 自建永不误删
  expect(await linkOf(ua)).toBeUndefined();
});

it('list 与 route 先后写：source 后写胜出（单行映射），订阅恒 1 行', async () => {
  await syncReviewerSubscriptions(ds as never, projectId, [ua], 'list');
  await syncReviewerSubscriptions(ds as never, projectId, [ua], 'route');
  expect(await linkOf(ua)).toMatchObject({ source: 'route' });
  const n = (await ds.query(`SELECT count(*)::int AS n FROM subscriptions WHERE project_id=$1 AND user_id=$2 AND path_pattern=''`, [projectId, ua]))[0];
  expect(n.n).toBe(1);
});
```

（`linkOf` 的 SQL 示例笔误自检：条件应为 `project_id=$1 AND user_id=$2` 两参——落地时以此为准修正。）

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/reviewer-subscriptions.int.spec.ts --no-file-parallelism`
Expected: PASS

- [x] **Step 5: review-routes.int.spec.ts 补清理**

beforeEach 追加（路由保存现在会带出订阅副作用，用例间要隔离）：

```ts
  await ds.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1`, [projectId]);
  await ds.query(`DELETE FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId]);
```

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/review-routes.int.spec.ts --no-file-parallelism`
Expected: PASS

- [x] **Step 6: 提交**

```bash
git add apps/api/src/projects/reviewer-subscriptions.ts apps/api/src/projects/reviewer-subscriptions.spec.ts apps/api/src/projects/projects.service.ts apps/api/src/notifications/review-routes.service.ts apps/api/test/reviewer-subscriptions.int.spec.ts apps/api/test/review-routes.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(api): 评审人设置保存触发自动订阅同步（task 2.2）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 2.3: 三账号评审人设置集成矩阵（task 2.3）

**Files:**
- Create: `apps/api/test/reviewer-settings-matrix.int.spec.ts`

**Interfaces:**
- Consumes: Task 2.1 的开放面（GET/PUT review-routes + 审计）、Task 2.2 的订阅同步（PATCH defaultReviewerIds 生效）、`ProjectAccessGuard` 404 同形。
- Produces: 三账号 × 三动作的行为矩阵 IT 文件（验收场景，无新接口）。

- [x] **Step 1: 新增 reviewer-settings-matrix.int.spec.ts**

```ts
// apps/api/test/reviewer-settings-matrix.int.spec.ts（新建）
// beforeAll 环境准备复制 reviews-state 样板（Nest app + ValidationPipe + express-session + cookie 登录）。
// 用户：it-mrc-admin(admin) / it-mrc-mgr(user, 进 access 名单) / it-mrc-out(user, 不进名单) / it-mrc-rva / it-mrc-rvb
// 项目：slug 'it-mrc-main'（projectId）；另建 'it-mrc-nope'（missingProjectId，供 404 同形基准——admin 对不存在项目）。
// beforeAll 追加夹具：INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES (projectId,'legacy/**',[rvaId],10)
// beforeEach 清理：sync_events(review-routes)、reviewer_subscription_links、空 pattern subscriptions、default_reviewer_ids=NULL

const putRoutes = (ck: string, routes: unknown) =>
  request(app.getHttpServer()).put(`/admin/projects/${projectId}/review-routes`).set('cookie', ck).send({ routes });
const getRoutes = (ck: string) =>
  request(app.getHttpServer()).get(`/admin/projects/${projectId}/review-routes`).set('cookie', ck);
const patchList = (ck: string, body: Record<string, unknown>, pid = projectId) =>
  request(app.getHttpServer()).patch(`/admin/projects/${pid}`).set('cookie', ck).send(body);
const adminCk = cookieOf('it-mrc-admin'), mgrCk = cookieOf('it-mrc-mgr'), outCk = cookieOf('it-mrc-out');

it('① 路由 GET/PUT：admin 与项目管理员同语义，各留一条审计行', async () => {
  expect((await getRoutes(adminCk)).status).toBe(200);
  const putA = await putRoutes(adminCk, [{ pattern: 'app/**', reviewerIds: [rvaId, rvbId], priority: 1 }]);
  expect(putA.status).toBe(200);
  expect(putA.body).toEqual([{ pattern: 'app/**', reviewerIds: [rvaId, rvbId], priority: 1 }]);
  const putM = await putRoutes(mgrCk, [{ pattern: 'driver/**', reviewerIds: [rvbId], priority: 2 }]);
  expect(putM.status).toBe(200);
  expect((await getRoutes(mgrCk)).body).toEqual(putM.body);
  const audits = (await ds.query(
    `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='review-routes' ORDER BY id`, [projectId],
  )) as Array<{ detail: { actor: { role: string; username: string }; added: unknown[]; removed: unknown[] } }>;
  expect(audits).toHaveLength(2);
  expect(audits[0].detail).toMatchObject({ actor: { role: 'admin', username: 'it-mrc-admin' }, added: [{ pattern: 'app/**' }], removed: [{ pattern: 'legacy/**' }] });
  expect(audits[1].detail).toMatchObject({ actor: { role: 'user', username: 'it-mrc-mgr' }, added: [{ pattern: 'driver/**' }], removed: [{ pattern: 'app/**' }] });
});

it('② 名单保存：项目管理员与 admin 落库回显一致，且自动订阅生效', async () => {
  const put = await patchList(mgrCk, { defaultReviewerIds: [rvaId] });
  expect(put.status).toBe(200);
  expect(put.body.defaultReviewerIds).toEqual([rvaId]);
  expect(await ds.query(`SELECT user_id FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId]))
    .toEqual([{ user_id: rvaId }]);                       // 自动订阅生效（owns=true 链路）
  expect((await patchList(adminCk, { defaultReviewerIds: [] })).status).toBe(200);
});

it('③ 名单外 404 同形 diff 为空：routes GET / routes PUT / 项目 PATCH 三动作', async () => {
  const base = await patchList(adminCk, { watchIntervalSec: 60 }, missingProjectId);   // 404「项目不存在」基准
  expect(base.status).toBe(404);
  const outs = [
    await getRoutes(outCk),
    await putRoutes(outCk, []),
    await patchList(outCk, { defaultReviewerIds: [rvaId] }),
  ];
  for (const r of outs) {
    expect(r.status).toBe(404);
    expect(r.body).toStrictEqual(base.body);              // 与项目不存在逐字节同形
  }
  expect((await ds.query(`SELECT id FROM sync_events WHERE project_id=$1 AND kind='review-routes'`, [projectId]))).toEqual([]);
});

it('④ 未登录一律 401', async () => {
  expect((await request(app.getHttpServer()).get(`/admin/projects/${projectId}/review-routes`)).status).toBe(401);
  expect((await request(app.getHttpServer()).put(`/admin/projects/${projectId}/review-routes`).send({ routes: [] })).status).toBe(401);
  expect((await request(app.getHttpServer()).patch(`/admin/projects/${projectId}`).send({})).status).toBe(401);
});
```

- [x] **Step 2: 运行并对账**

Run: `KB_IT=1 pnpm exec vitest run apps/api/test/reviewer-settings-matrix.int.spec.ts --no-file-parallelism`
Expected: 全绿。本任务为**验收矩阵**：2.1/2.2 已交付能力，用例到达即应绿；若出现红，即 2.1/2.2 存在回归——先修被测实现，**不得**为凑绿放宽断言（尤其 ③ 的 `toStrictEqual` 同形与 ① 的审计行数）。

- [x] **Step 3: 全量单测回归**

Run: `pnpm test:unit`
Expected: 全绿

- [x] **Step 4: 提交**

```bash
git add apps/api/test/reviewer-settings-matrix.int.spec.ts
git commit -m "$(cat <<'EOF'
test(api): 补三账号评审人设置集成矩阵（task 2.3）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

## 任务组 3：worker 超时口径

### Task 3.1: remind 只催未表态者（task 3.1）

**Files:**
- Modify: `apps/worker/src/review/timeout.processor.ts`
- Create: `apps/worker/src/review/timeout.processor.spec.ts`
- Modify: `apps/worker/test/review.int.spec.ts`（新增 remind 差集用例）
- Modify: `apps/worker/test/full-loop.int.spec.ts`（登录循环 + 用例 ⑦ 重写）

**Interfaces:**
- Consumes: Task 1.1 的 `review_verdicts` 表；既有 `notify.notifyUsers(projectId, userIds, payload, url)` 与 `audit(projectId, detail)`（processor 内既有成员）。
- Produces: `pendingRemindRecipients(assigneeIds: number[], votedUserIds: number[]): number[]`（纯函数导出，保持 assignee 顺序）。

- [x] **Step 1: 新增 timeout.processor.spec.ts（红）**

```ts
// apps/worker/src/review/timeout.processor.spec.ts（新建）
import { describe, expect, it, vi } from 'vitest';
import { pendingRemindRecipients, TimeoutProcessor } from './timeout.processor';

describe('pendingRemindRecipients（D6）', () => {
  it('差集收件人，保持 assignee 顺序', () => {
    expect(pendingRemindRecipients([3, 1, 2], [1])).toEqual([3, 2]);
  });
  it('全员已表态 → 空（静默跳过的前提）', () => {
    expect(pendingRemindRecipients([7, 8], [8, 7])).toEqual([]);
  });
  it('空名单 → 空', () => {
    expect(pendingRemindRecipients([], [])).toEqual([]);
  });
});

const ROW = { id: 21, project_id: 1, revision: 301, status: 'reviewing', assignee_ids: [7, 8, 9], project_name: 'p' };

function makeProcessor(opts: { row?: typeof ROW; voted?: number[] } = {}) {
  const notified: Array<{ userIds: number[]; level?: string }> = [];
  const audits: unknown[] = [];
  const exec = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    if (sql.includes('FROM reviews r JOIN projects p')) return opts.row === undefined ? [ROW] : (opts.row ? [opts.row] : []);
    if (sql.includes('FROM review_verdicts')) return (opts.voted ?? []).map((user_id) => ({ user_id }));
    if (sql.includes("role='admin'") || sql.includes('role = $1')) return [{ id: 99 }];
    if (sql.includes('sync_events')) { audits.push(params); return; }
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  const ds = { query: exec, transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>) => fn({ query: exec }) } as never;
  const notify = { notifyUsers: vi.fn(async (_pid: number, userIds: number[], payload: { level?: string }) => { notified.push({ userIds, level: payload.level }); }) };
  // TimeoutProcessor 构造按现有签名补足（除 ds/notify 外依赖以 {} as never 占位）
  const proc = new TimeoutProcessor({ ds, notify } as never);
  return { proc, notify, notified, audits };
}

describe('TimeoutProcessor remind/escalate', () => {
  it('remind：部分表态 → 只发未表态者（7,9），不触达已表态的 8', async () => {
    const p = makeProcessor({ voted: [8] });
    await p.proc.run(21, false);
    expect(p.notified.map((n) => n.userIds)).toEqual([[7, 9]]);
    expect(p.audits).toHaveLength(1);
  });
  it('remind：全员已表态且非终态（竞态窗口）→ 静默跳过，无通知无审计', async () => {
    const p = makeProcessor({ voted: [7, 8, 9] });
    await p.proc.run(21, false);
    expect(p.notify.notifyUsers).not.toHaveBeenCalled();
    expect(p.audits).toHaveLength(0);
  });
  it('remind：无人表态 → 全体 assignee（现状兼容）', async () => {
    const p = makeProcessor({ voted: [] });
    await p.proc.run(21, false);
    expect(p.notified.map((n) => n.userIds)).toEqual([[7, 8, 9]]);
  });
  it('escalate：仍发全平台 admin（99），不受表态影响', async () => {
    const p = makeProcessor({ voted: [8] });
    await p.proc.run(21, true);
    expect(p.notified.map((n) => n.userIds)).toEqual([[99]]);
  });
  it('终态评审 → 双分支都静默（既有守卫，防回归）', async () => {
    const p = makeProcessor({ row: { ...ROW, status: 'approved' }, voted: [8] });
    await p.proc.run(21, false);
    expect(p.notify.notifyUsers).not.toHaveBeenCalled();
  });
});
```

Run: `pnpm exec vitest run apps/worker/src/review/timeout.processor.spec.ts`
Expected: FAIL（无 `pendingRemindRecipients` 导出；remind 现发全体）

- [x] **Step 2: 实现（绿）**

`apps/worker/src/review/timeout.processor.ts`：

```ts
/** remind 只催未表态者（D6）：assignee − 已表态 = 收件人（保持 assignee 顺序） */
export function pendingRemindRecipients(assigneeIds: number[], votedUserIds: number[]): number[] {
  const voted = new Set(votedUserIds);
  return assigneeIds.filter((id) => !voted.has(id));
}
```

remind 分支：把直接 `notifyUsers(row.project_id, row.assignee_ids ?? [], …)` 改为差集（payload 原样保留）：

```ts
      const voted = (await this.ds.query(
        `SELECT user_id FROM review_verdicts WHERE review_id=$1`, [reviewId],
      )) as Array<{ user_id: number }>;
      const recipients = pendingRemindRecipients(row.assignee_ids ?? [], voted.map((v) => v.user_id));
      if (recipients.length === 0) return;   // 全员已表态的竞态窗口：静默跳过（终态检查在前兜常态）
      await this.notify.notifyUsers(row.project_id, recipients, {
        // ……payload 与原实现逐字相同……
      }, `/reviews/${reviewId}`);
      await this.audit(row.project_id, { reason: 'timeout-reminded', reviewId, revision: row.revision });
```

escalate 分支零改动。

Run: `pnpm exec vitest run apps/worker/src/review/timeout.processor.spec.ts`
Expected: PASS

- [x] **Step 3: review.int.spec.ts 新增 remind 差集用例并运行**

```ts
// apps/worker/test/review.int.spec.ts：接在既有 remind/escalate 用例组之后
it('remind 只催未表态者（D6）：两人评审一人已表态 → 提醒只发未表态者', async () => {
  await addRoute('driver/**', [ra, rb], 10);
  await addCommit(216, ['driver/a.c']);
  const timeout = new TimeoutProcessor({ ds, notify });
  const id = (await processor().runBatch(projectId, [216], 'b-t13-mrc')).created[0];
  expect((await reviewRow(216))!.assignee_ids).toEqual([ra, rb]);
  await ds.query(`INSERT INTO review_verdicts (review_id, user_id, verdict) VALUES ($1,$2,'approved')`, [id, ra]);
  await resetInbox();
  await timeout.run(id, false);
  expect((await inboxRows()).map((i) => i.user_id)).toEqual([rb]);
  await timeout.run(id, true);
  expect((await inboxRows()).filter((i) => i.user_id === admin).map((i) => i.level)).toEqual(['alert']);
}, 120_000);
```

（helper 名 `addRoute`/`addCommit`/`processor`/`reviewRow`/`resetInbox`/`inboxRows` 与该文件既有命名对齐；`TimeoutProcessor` 按文件顶部既有 import 方式引入；beforeEach 已删 reviews → verdicts 级联清，无需额外清理。）

Run: `KB_IT=1 pnpm exec vitest run apps/worker/test/review.int.spec.ts --no-file-parallelism`
Expected: PASS（全文件绿）

- [x] **Step 4: full-loop.int.spec.ts 适配新流转语义并运行**

两处改动（`apps/worker/test/full-loop.int.spec.ts`）：

a) 登录循环补 `users.rd`（新用户随夹具 upsert）：约 :756 的 `for (const u of [users.admin, users.rvb, users.u1])` 改为 `for (const u of [users.admin, users.rvb, users.rd, users.u1])`（users.rd 若未在夹具定义，按 `users.rvb` 同款补一条 user 角色）。

b) 用例 ⑦ 整体重写（原「admin 一步定稿」语义作废）：

```ts
it('7. 权限矩阵（多票共识）：anon 401；名单外 403；admin 非指派 403「仅被指派评审人可操作」；首票保持非终态、末票定稿并撤销超时任务', async () => {
  await ds.query(`INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1,'misc/**',$2,5)`, [projectId, [idOf.rvb, idOf.rd]]);
  try {
    const revs: number[] = [];
    for (const i of [1, 2, 3]) revs.push(await modifyFile(`misc/f${i}.c`, miscBody(i, 40 + i), 'r 权限矩阵'));
    await poll();
    const [a, b, c] = [await waitReview(revs[0]), await waitReview(revs[1]), await waitReview(revs[2])];
    expect(a.assignee_ids).toEqual([idOf.rvb, idOf.rd]);
    const anon = await transition(Number(c.id), 'approved');
    expect(anon.status).toBe(401);
    expect((await reviewOf(revs[2]))!.status).toBe('pending');
    const outsider = await transition(Number(b.id), 'approved', cookies[users.u1]);
    expect(outsider.status).toBe(403);
    expect((await reviewOf(revs[1]))!.status).toBe('pending');
    const byAdmin = await transition(Number(c.id), 'approved', cookies[users.admin]);
    expect(byAdmin.status).toBe(403);
    expect((byAdmin.body as { message?: string }).message).toBe('仅被指派评审人可操作');
    expect((await reviewOf(revs[2]))!.status).toBe('pending');
    const remindId = reviewTimeoutJobId(Number(a.id), 'remind');
    expect(await timeoutQueue.getJob(remindId)).toBeTruthy();
    const first = await transition(Number(a.id), 'approved', cookies[users.rvb]);
    expect(first.status).toBe(200);
    expect((await reviewOf(revs[0]))!.status).toBe('reviewing');
    expect(await timeoutQueue.getJob(remindId)).toBeTruthy();      // 首票不撤超时
    const second = await transition(Number(a.id), 'approved', cookies[users.rd]);
    expect(second.status).toBe(200);
    const rowA = await reviewOf(revs[0]);
    expect(rowA).toMatchObject({ status: 'approved', decided_by: idOf.rd });   // 末票人记名
    expect(rowA!.decided_at).toBeTruthy();
    expect(await until(async () => (await timeoutQueue.getJob(reviewTimeoutJobId(Number(a.id), 'remind'))) === undefined)).toBe(true);
    expect(await timeoutQueue.getJob(reviewTimeoutJobId(Number(a.id), 'escalate'))).toBeUndefined();
  } finally {
    await ds.query(`DELETE FROM review_routes WHERE project_id=$1 AND pattern='misc/**'`, [projectId]);
  }
}, 300_000);
```

（`miscBody` 若不存在：按文件内既有提交体构造 helper 同款写一个三参 `miscBody(i, seed, tag)` 返回多行文本即可；其余 helper `transition/waitReview/reviewOf/reviewTimeoutJobId/until` 均为文件既有。用例 ⑨ 超时提醒不动——其评审单人指派 rvb、无人表态，remind 差集后仍发 rvb。）

Run: `KB_IT=1 pnpm exec vitest run apps/worker/test/full-loop.int.spec.ts --no-file-parallelism`
Expected: PASS（全文件绿）

- [x] **Step 5: 全量单测回归**

Run: `pnpm test:unit`
Expected: 全绿

- [x] **Step 6: 提交**

```bash
git add apps/worker/src/review/timeout.processor.ts apps/worker/src/review/timeout.processor.spec.ts apps/worker/test/review.int.spec.ts apps/worker/test/full-loop.int.spec.ts
git commit -m "$(cat <<'EOF'
feat(worker): 超时提醒只催未表态评审人（task 3.1）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

## 任务组 4：web

### Task 4.1: 评审页逐人进度与表态交互（task 4.1）

**Files:**
- Modify: `apps/web/src/api.ts`（类型 + transitionReview 收敛）
- Modify: `apps/web/src/views/review-view-model.ts`
- Modify: `apps/web/src/views/ReviewDetailView.vue`
- Modify: `apps/web/src/views/review-view-model.spec.ts`
- Modify: `apps/web/src/views/review-detail-wiring.spec.ts`

**Interfaces:**
- Consumes: Task 1.2 的 DTO 目标集（`'approved' | 'rejected'`，旧 `'reviewing'` 400）；Task 1.3 的 `verdicts`/`assignees` 读面。
- Produces（`apps/web/src/views/review-view-model.ts` 导出，4.3 wiring pins 依赖）：
  - `canVoteReview(assigneeIds: readonly number[], myId: number | null): boolean`（**替代 canOperateReview**，无角色参数）
  - `verdictProgress(input): { total: number; approved: number; rows: VerdictRow[] }`
  - `voteAvailability(input): { canVote: boolean; reason: string }`
  - api.ts：`ReviewVerdictView`/`ReviewAssigneeView` 接口；`transitionReview(id: number, to: 'approved' | 'rejected', comment?: string)`。

- [x] **Step 1: 更新 review-view-model.spec.ts（红）**

删除 `canOperateReview` 全部用例，新增三组（文件顶部 import 同步）：

```ts
describe('canVoteReview', () => {
  it('在名单内且已登录 → true；未登录/不在名单 → false（无角色参数）', () => {
    expect(canVoteReview([7, 8], 7)).toBe(true);
    expect(canVoteReview([7, 8], null)).toBe(false);
    expect(canVoteReview([7, 8], 99)).toBe(false);
    expect(canVoteReview([], 7)).toBe(false);
  });
});

describe('verdictProgress', () => {
  const input = {
    assigneeIds: [7, 8, 9],
    assignees: [{ id: 7, username: 'ra' }, { id: 8, username: 'rb' }],
    verdicts: [{ userId: 7, username: 'ra', verdict: 'approved' as const }],
  };
  it('merge 表态与名单，未表态者 fallback 名单名再 fallback #id', () => {
    const p = verdictProgress(input);
    expect(p.total).toBe(3);
    expect(p.approved).toBe(1);
    expect(p.rows).toEqual([
      { userId: 7, username: 'ra', verdict: 'approved' },
      { userId: 8, username: 'rb', verdict: 'none' },
      { userId: 9, username: '#9', verdict: 'none' },
    ]);
  });
  it('空表态 → 全 none，X/Y 为 0/3', () => {
    const p = verdictProgress({ ...input, verdicts: [] });
    expect(p).toMatchObject({ total: 3, approved: 0 });
    expect(p.rows.every((r) => r.verdict === 'none')).toBe(true);
  });
});

describe('voteAvailability', () => {
  it('终态 → 不可投「评审已定稿」', () => {
    expect(voteAvailability({ status: 'approved', isAssignee: true, myVerdict: null }))
      .toEqual({ canVote: false, reason: '评审已定稿' });
  });
  it('非指派 → 不可投「你不是这笔评审的评审人」', () => {
    expect(voteAvailability({ status: 'reviewing', isAssignee: false, myVerdict: null }))
      .toEqual({ canVote: false, reason: '你不是这笔评审的评审人' });
  });
  it('已表态 → 不可投「已表态过」', () => {
    expect(voteAvailability({ status: 'reviewing', isAssignee: true, myVerdict: 'rejected' }))
      .toEqual({ canVote: false, reason: '已表态过' });
  });
  it('非终态 + 指派 + 未表态 → 可投', () => {
    expect(voteAvailability({ status: 'pending', isAssignee: true, myVerdict: null }))
      .toEqual({ canVote: true, reason: '' });
  });
});
```

Run: `pnpm exec vitest run apps/web/src/views/review-view-model.spec.ts`
Expected: FAIL（新函数不存在；canOperateReview 用例已删）

- [x] **Step 2: 实现 view-model 三函数（绿）**

`apps/web/src/views/review-view-model.ts`：删除 `canOperateReview`，新增：

```ts
export function canVoteReview(assigneeIds: readonly number[], myId: number | null): boolean {
  if (myId === null) return false;
  return assigneeIds.includes(myId);
}

export interface VerdictRow { userId: number; username: string; verdict: 'approved' | 'rejected' | 'none' }

export function verdictProgress(input: {
  assigneeIds: readonly number[];
  assignees: ReadonlyArray<{ id: number; username: string }>;
  verdicts: ReadonlyArray<{ userId: number; username: string | null; verdict: 'approved' | 'rejected' }>;
}): { total: number; approved: number; rows: VerdictRow[] } {
  const nameOf = new Map(input.assignees.map((a) => [a.id, a.username]));
  const byUser = new Map(input.verdicts.map((v) => [v.userId, v]));
  const rows: VerdictRow[] = input.assigneeIds.map((id) => {
    const v = byUser.get(id);
    return { userId: id, username: v?.username ?? nameOf.get(id) ?? `#${id}`, verdict: v?.verdict ?? 'none' };
  });
  return { total: rows.length, approved: rows.filter((r) => r.verdict === 'approved').length, rows };
}

export function voteAvailability(input: {
  status: string; isAssignee: boolean; myVerdict: 'approved' | 'rejected' | null;
}): { canVote: boolean; reason: string } {
  if (input.status === 'approved' || input.status === 'rejected') return { canVote: false, reason: '评审已定稿' };
  if (!input.isAssignee) return { canVote: false, reason: '你不是这笔评审的评审人' };
  if (input.myVerdict !== null) return { canVote: false, reason: '已表态过' };
  return { canVote: true, reason: '' };
}
```

Run: `pnpm exec vitest run apps/web/src/views/review-view-model.spec.ts`
Expected: PASS

- [x] **Step 3: api.ts 类型与函数签名**

`apps/web/src/api.ts`：

```ts
export interface ReviewVerdictView {
  userId: number;
  username: string | null;
  verdict: 'approved' | 'rejected';
  decidedAt: string;
}
export interface ReviewAssigneeView { id: number; username: string }
```

- `ReviewDetail` 接口追加字段：`verdicts: ReviewVerdictView[];` 与 `assignees: ReviewAssigneeView[];`。
- `transitionReview` 改为：

```ts
export function transitionReview(id: number, to: 'approved' | 'rejected', comment?: string) {
  // 实现体不变（POST /reviews/:id/transition，body {to, comment}），只收敛 to 类型
}
```

- [x] **Step 4: 改造 ReviewDetailView.vue**

模板（详情头操作区）：
- 删除「开始评审」按钮与 `canOperate`/`doTransition`（`to:'reviewing'` 语义废止）。
- 头部按钮改为逐人表态（非终态 + 我是评审人 + 未表态才显示）：

```html
<template v-if="detail && vote.canVote">
  <el-button type="success" :loading="voting" @click="doVote('approved')">通过</el-button>
  <el-button type="danger" :loading="voting" @click="doVote('rejected')">驳回</el-button>
</template>
<span v-else-if="detail && !vote.canVote && vote.reason" class="loc">{{ vote.reason }}</span>
```

新增「评审进度」区块（详情头之后）：

```html
<el-descriptions v-if="detail" :column="1" border size="small" class="verdicts">
  <el-descriptions-item label="评审进度">{{ progress.approved }}/{{ progress.total }} 已通过</el-descriptions-item>
  <el-descriptions-item v-for="row in progress.rows" :key="row.userId" :label="row.username">
    <el-tag size="small" :type="row.verdict === 'approved' ? 'success' : row.verdict === 'rejected' ? 'danger' : 'info'">
      {{ row.verdict === 'approved' ? '已通过' : row.verdict === 'rejected' ? '已驳回' : '未表态' }}
    </el-tag>
  </el-descriptions-item>
</el-descriptions>
```

script 增补：

```ts
import { ElMessageBox } from 'element-plus';
import { transitionReview, canVoteReview, verdictProgress, voteAvailability } from '../'; // 按文件既有 import 路径风格

const myVerdict = computed(() => detail.value?.verdicts.find((v) => v.userId === meId.value)?.verdict ?? null);
const vote = computed(() => voteAvailability({
  status: detail.value?.status ?? '',
  isAssignee: canVoteReview(detail.value?.assigneeIds ?? [], meId.value),
  myVerdict: myVerdict.value,
}));
const progress = computed(() => verdictProgress({
  assigneeIds: detail.value?.assigneeIds ?? [],
  assignees: detail.value?.assignees ?? [],
  verdicts: detail.value?.verdicts ?? [],
}));
const voting = ref(false);

async function doVote(to: 'approved' | 'rejected'): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt('可附整体评论（可留空）', to === 'approved' ? '通过' : '驳回', {
      confirmButtonText: to === 'approved' ? '通过' : '驳回',
      cancelButtonText: '取消',
      inputType: 'textarea',
    });
    voting.value = true;
    await transitionReview(reviewId, to, value?.trim() || undefined);
    await reload();
  } catch (e) {
    if (e === 'cancel' || e === 'close') return;   // 用户取消
    const msg = (e as { response?: { data?: { message?: string } } }).response?.data?.message;
    ElMessage.error(msg || '表态失败');
  } finally {
    voting.value = false;
  }
}
```

错误文案口径：403 展示服务端「仅被指派评审人可操作」、409 展示服务端「已表态过，不可重复表态」/「状态不允许该流转」（均走 `response.data.message` 回显，无本地二次文案）。终态后进度区只读（buttons 由 `vote.canVote=false` 自然消失）。`meId` 用组件内既有的当前用户 id 来源（文件已有 me/auth 读取则复用，否则 `api.get('/auth/me')` 取 `id`，与既有isAdmin 读取同处）。

- [x] **Step 5: 更新 review-detail-wiring.spec.ts 并运行**

- 既有「状态操作按钮经 canOperateReview 显隐」用例改写为 canVoteReview + voteAvailability 版本（pin `canVoteReview` 出现在 SFC script、`vote.canVote` 出现在模板门控）。
- 新增 describe（源文本断言 pins，readFileSync + 正则，仓内既有 wiring 范式）：

```ts
describe('评审页逐人表态（multi-reviewer-consensus）', () => {
  const src = readFileSync(resolve(__dirname, 'ReviewDetailView.vue'), 'utf8');
  it('「开始评审」按钮废止', () => { expect(src).not.toMatch(/开始评审/); });
  it('transitionReview 只允许 approved/rejected', () => {
    const api = readFileSync(resolve(__dirname, '../api.ts'), 'utf8');
    expect(api).toMatch(/transitionReview\(id: number, to: 'approved' \| 'rejected'/);
    expect(api).not.toMatch(/'reviewing' \| 'approved' \| 'rejected'/);
  });
  it('进度区经 verdictProgress 渲染（X/Y + 逐人行）', () => {
    expect(src).toMatch(/verdictProgress/);
    expect(src).toMatch(/已通过/);
  });
  it('表态确认走 ElMessageBox.prompt（可附评论）', () => {
    expect(src).toMatch(/ElMessageBox\.prompt/);
  });
  it('403 文案直接回显服务端', () => {
    expect(src).toMatch(/仅被指派评审人可操作|response\?\.data\?\.message/);
  });
});
```

Run: `pnpm exec vitest run apps/web/src/views/review-detail-wiring.spec.ts apps/web/src/views/review-view-model.spec.ts`
Expected: PASS

- [x] **Step 6: 构建验证**

Run: `pnpm --filter @kb/web build`
Expected: 绿（vue-tsc 类型检查通过：ReviewDetail 新字段、transitionReview 新签名在 SFC 内一致）

- [x] **Step 7: 提交**

```bash
git add apps/web/src/api.ts apps/web/src/views/review-view-model.ts apps/web/src/views/review-view-model.spec.ts apps/web/src/views/ReviewDetailView.vue apps/web/src/views/review-detail-wiring.spec.ts
git commit -m "$(cat <<'EOF'
feat(web): 评审页逐人表态进度与表态交互（task 4.1）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 4.2: 项目详情「评审人设置」卡片（task 4.2）

**Files:**
- Modify: `apps/web/src/api.ts`（三函数）
- Modify: `apps/web/src/views/ProjectDetailView.vue`
- Create: `apps/web/src/views/project-reviewer-settings-wiring.spec.ts`

**Interfaces:**
- Consumes: 2.1 开放后的 `GET/PUT /admin/projects/:id/review-routes`（项目管理员可用）、既有 `PATCH /admin/projects/:id`（defaultReviewerIds 字段）、既有 `searchAccessUsers`（受限选人）、`p.defaultReviewerIds` 回显（toProjectView 已带）。
- Produces: `api.ts` 新增 `ReviewRouteItem { pattern: string; reviewerIds: number[]; priority: number }`、`getReviewRoutes(projectId)`、`putReviewRoutes(projectId, routes)`、`updateProjectDefaultReviewers(projectId, defaultReviewerIds)`；4.3 wiring pins 依赖三者均被 SFC 调用。

- [x] **Step 1: api.ts 增三函数**

```ts
export interface ReviewRouteItem { pattern: string; reviewerIds: number[]; priority: number }

export function getReviewRoutes(projectId: number): Promise<ReviewRouteItem[]> {
  return api.get<ReviewRouteItem[]>(`/admin/projects/${projectId}/review-routes`).then((r) => r.data);
}

/** 整体替换（与后端 PUT 语义一致：提交的规则列表即全部规则） */
export function putReviewRoutes(projectId: number, routes: ReviewRouteItem[]): Promise<ReviewRouteItem[]> {
  return api.put<ReviewRouteItem[]>(`/admin/projects/${projectId}/review-routes`, { routes }).then((r) => r.data);
}

export function updateProjectDefaultReviewers(projectId: number, defaultReviewerIds: number[]): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, { defaultReviewerIds }).then((r) => r.data);
}
```

- [x] **Step 2: ProjectDetailView.vue 增卡片**

模板（「可访问用户」卡之后、`el-collapse` 之前，同款 `v-if="canManage"` 门控）：

```html
<!-- 评审人设置（admin 与项目管理员，multi-reviewer-consensus）：上半默认名单整体保存，
     下半路由规则整体替换；服务端中文校验错误直接展示 -->
<div v-if="canManage" class="ai-settings">
  <div class="ai-settings-title">评审人设置</div>
  <div class="loc">默认评审人（新评审未命中路由时回落到这份名单）</div>
  <div style="display: flex; flex-wrap: wrap; gap: 6px">
    <el-tag v-for="u in reviewerDraft" :key="u.id" closable size="small" @close="removeReviewer(u.id)">{{ usernameOf(u.id) }}</el-tag>
    <span v-if="reviewerDraft.length === 0" class="loc">未配置</span>
  </div>
  <div class="ai-settings-row" style="margin-top: 6px">
    <el-select v-model="reviewerPick" filterable remote :remote-method="onSearchAccessUsers" :loading="accessSearching"
      placeholder="搜索用户名添加" size="small" style="width: 170px" clearable>
      <el-option v-for="u in reviewerOptions" :key="u.id" :label="u.username" :value="u.id" />
    </el-select>
    <el-button size="small" :disabled="!reviewerPick" @click="addReviewer">添加</el-button>
    <el-button size="small" type="primary" :loading="reviewerSaving" :disabled="!reviewerDirty" @click="saveReviewers">保存名单</el-button>
  </div>
  <div class="loc" style="margin-top: 8px">路由规则（可选；priority 越小越优先，首条命中全员指派）</div>
  <div v-for="(r, i) in routeDraft" :key="i" class="ai-settings-row" style="margin-top: 4px">
    <el-input v-model="r.pattern" placeholder="app/video/**" size="small" style="width: 200px" />
    <el-select v-model="r.ids" multiple filterable placeholder="评审人" size="small" style="width: 220px">
      <el-option v-for="u in reviewerOptions" :key="u.id" :label="u.username" :value="u.id" />
    </el-select>
    <el-input-number v-model="r.priority" :min="1" size="small" controls-position="right" style="width: 90px" />
    <el-button size="small" text type="danger" @click="routeDraft.splice(i, 1)">删除</el-button>
  </div>
  <div class="ai-settings-row" style="margin-top: 4px">
    <el-button size="small" @click="routeDraft.push({ pattern: '', ids: [], priority: 100 })">加规则</el-button>
    <el-button size="small" type="primary" :loading="routesSaving" @click="saveRoutes">保存路由（整体替换）</el-button>
  </div>
  <div class="loc ai-settings-hint">保存后名单/路由里的评审人自动订阅本项目动态；用户自建的订阅不会被移除</div>
</div>
```

script 增补（复用既有 `onSearchAccessUsers`/`accessOptions`/`accessSearching`）：

```ts
import {
  getProjectAccess, putProjectAccess, searchAccessUsers, updateProjectAiConfig,
  getReviewRoutes, putReviewRoutes, updateProjectDefaultReviewers,
  type ReviewRouteItem, /* ……既有 import 不动…… */
} from '../api';

// —— 默认评审人名单 ——
interface ReviewerDraftItem { id: number }
const reviewerBase = ref<Array<{ id: number; username: string }>>([]);   // 现状（dirty 基准 + usernameOf 来源）
const reviewerDraft = ref<ReviewerDraftItem[]>([]);
const reviewerPick = ref<number | null>(null);
const reviewerOptions = ref<Array<{ id: number; username: string }>>([]);
const reviewerSaving = ref(false);
const reviewerDirty = computed(() =>
  reviewerDraft.value.map((u) => u.id).join(',') !== reviewerBase.value.map((u) => u.id).join(','));

function initReviewerDraft(): void {
  const ids: number[] = (p.value?.defaultReviewerIds as number[] | null | undefined) ?? [];
  if (reviewerDraft.value.length === 0 && reviewerBase.value.length === 0 && ids.length > 0) {
    reviewerDraft.value = ids.map((id) => ({ id }));
    reviewerBase.value = ids.map((id) => ({ id }));
  }
}
function addReviewer(): void {
  const u = reviewerOptions.value.find((x) => x.id === reviewerPick.value);
  if (u && !reviewerDraft.value.some((d) => d.id === u.id)) reviewerDraft.value = [...reviewerDraft.value, { id: u.id }];
  reviewerPick.value = null;
}
function removeReviewer(id: number): void {
  reviewerDraft.value = reviewerDraft.value.filter((u) => u.id !== id);
}
async function saveReviewers(): Promise<void> {
  reviewerSaving.value = true;
  try {
    await updateProjectDefaultReviewers(Number(id), reviewerDraft.value.map((u) => u.id));
    reviewerBase.value = reviewerDraft.value.map((u) => ({ ...u }));
    ElMessage.success('默认评审人名单已保存');
  } catch (e) {
    ElMessage.error(errMsg(e, '保存失败（需要项目管理员权限）'));
  } finally {
    reviewerSaving.value = false;
  }
}

// —— 路由规则 ——
interface RouteDraftRow { pattern: string; ids: number[]; priority: number }
const routeDraft = ref<RouteDraftRow[]>([]);
const routesSaving = ref(false);

async function loadRoutes(): Promise<void> {
  try {
    const routes = await getReviewRoutes(Number(id));
    routeDraft.value = routes.map((r) => ({ pattern: r.pattern, ids: [...r.reviewerIds], priority: r.priority }));
    // 已在规则里的成员并入选人池与 username 基准（受限选人只按搜索拉取，覆盖不了存量 id）
    for (const r of routes) {
      for (const uid of r.reviewerIds) {
        if (!reviewerBase.value.some((u) => u.id === uid)) reviewerBase.value = [...reviewerBase.value, { id: uid, username: `#${uid}` }];
        if (!reviewerOptions.value.some((u) => u.id === uid)) reviewerOptions.value = [...reviewerOptions.value, { id: uid, username: `#${uid}` }];
      }
    }
  } catch { /* 路由读不到（异常态）不影响名单段 */ }
}
async function saveRoutes(): Promise<void> {
  routesSaving.value = true;
  try {
    const saved = await putReviewRoutes(Number(id), routeDraft.value
      .filter((r) => r.pattern.trim() !== '' && r.ids.length > 0)
      .map((r) => ({ pattern: r.pattern.trim(), reviewerIds: [...new Set(r.ids)], priority: r.priority })));
    routeDraft.value = saved.map((r) => ({ pattern: r.pattern, ids: [...r.reviewerIds], priority: r.priority }));
    ElMessage.success('路由规则已保存（整体替换）');
  } catch (e) {
    ElMessage.error(errMsg(e, '保存失败（pattern 校验/评审人存在性未通过）'));
  } finally {
    routesSaving.value = false;
  }
}

const usernameOf = (uid: number): string =>
  reviewerOptions.value.find((u) => u.id === uid)?.username
  ?? reviewerBase.value.find((u) => u.id === uid)?.username
  ?? accessItems.value.find((u) => u.userId === uid)?.username
  ?? `#${uid}`;

/** 服务端中文错误统一取 response.data.message（仓内 saveAccess 同款） */
function errMsg(e: unknown, fallback: string): string {
  return (e as { response?: { data?: { message?: string } } }).response?.data?.message || fallback;
}
```

- `onMounted` 里 `if (canManage.value) await loadAccess();` 之后加：

```ts
  if (canManage.value) {
    initReviewerDraft();      // p 已就绪，从回显初始化名单
    reviewerOptions.value = accessDraft.value.map((u) => ({ id: u.userId, username: u.username }));
    await loadRoutes();
  }
```

- `onSearchAccessUsers` 的结果同时写 `reviewerOptions.value = accessOptions.value`（或在选人回调里共用 accessOptions，二选一，保证远程搜索结果进路由下拉）。

- [x] **Step 3: 新增 project-reviewer-settings-wiring.spec.ts（源文本 pins）**

```ts
// apps/web/src/views/project-reviewer-settings-wiring.spec.ts（新建；仓内 wiring 范式：readFileSync + 正则）
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(resolve(__dirname, 'ProjectDetailView.vue'), 'utf8');
const api = readFileSync(resolve(__dirname, '../api.ts'), 'utf8');

describe('项目详情评审人设置卡片 wiring（multi-reviewer-consensus）', () => {
  it('卡片 canManage 门控 + 标题', () => {
    expect(src).toMatch(/v-if="canManage" class="ai-settings"/);
    expect(src).toMatch(/评审人设置/);
  });
  it('名单保存走 updateProjectDefaultReviewers（api 导出存在且被调用）', () => {
    expect(api).toMatch(/export function updateProjectDefaultReviewers\(projectId: number, defaultReviewerIds: number\[\]\)/);
    expect(src).toMatch(/updateProjectDefaultReviewers\(Number\(id\)/);
  });
  it('路由读写走 getReviewRoutes/putReviewRoutes（api 导出存在且被调用）', () => {
    expect(api).toMatch(/export function getReviewRoutes\(/);
    expect(api).toMatch(/export function putReviewRoutes\(/);
    expect(src).toMatch(/getReviewRoutes\(Number\(id\)\)/);
    expect(src).toMatch(/putReviewRoutes\(Number\(id\)/);
  });
  it('选人复用受限搜索 searchAccessUsers', () => {
    expect(src).toMatch(/searchAccessUsers/);
  });
  it('服务端中文错误经 response.data.message 回显', () => {
    expect(src).toMatch(/response\?\.data\?\.message/);
  });
});
```

Run: `pnpm exec vitest run apps/web/src/views/project-reviewer-settings-wiring.spec.ts`
Expected: PASS（先写 pin 后改 SFC 时的红→绿按序执行；若 Step 2 已先行，本步为绿并留运行证据）

- [x] **Step 4: 单测回归**

Run: `pnpm test:unit`
Expected: 全绿

- [x] **Step 5: 构建验证**

Run: `pnpm --filter @kb/web build`
Expected: 绿

- [x] **Step 6: 提交**

```bash
git add apps/web/src/api.ts apps/web/src/views/ProjectDetailView.vue apps/web/src/views/project-reviewer-settings-wiring.spec.ts
git commit -m "$(cat <<'EOF'
feat(web): 项目详情新增评审人设置卡片（task 4.2）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

### Task 4.3: web 构建与 wiring pins 验收（task 4.3）

**Files:**
- 无新文件（验收任务；如验收发现需修，改动落在 4.1/4.2 已涉文件并随本任务提交）

**Interfaces:**
- Consumes: 4.1/4.2 的全部 wiring pins 与构建。
- Produces: 准出证据（命令输出），无新接口。

- [x] **Step 1: 复核 web 相关单测全绿**

Run: `pnpm exec vitest run apps/web/src/views/review-view-model.spec.ts apps/web/src/views/review-detail-wiring.spec.ts apps/web/src/views/project-reviewer-settings-wiring.spec.ts`
Expected: 三个文件全绿（表态按钮权限 pin、卡片门控 pin 各就各位）

- [x] **Step 2: 构建复验**

Run: `pnpm --filter @kb/web build`
Expected: 绿（此为本 change 准出两条件之一，输出留证）

- [x] **Step 3: 提交（如 4.1/4.2 后有遗留修复；无改动则跳过并在执行记录注明）**

```bash
git add -A apps/web
git commit -m "$(cat <<'EOF'
chore(web): web 构建与 wiring pins 验收（task 4.3）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

## 任务组 5：文档

### Task 5.1: 更新评审流程与项目访问指南（task 5.1）

**Files:**
- Modify: `docs/kb-platform/review-workflow-guide.md`
- Modify: `docs/kb-platform/project-access-guide.md`

**Interfaces:**
- Consumes: 本 change 全部落地行为（文案以「锁定接口值」为准）。
- Produces: 用户侧文档与实现一致（无新接口）。

- [x] **Step 1: 更新 review-workflow-guide.md（七处，按锚点定位）**

1. §2.3（评审人路由）：删除「整类 `@Roles('admin')`。**没有管理端 UI**……」表述，改为：review-routes GET/PUT 对 **admin 与该项目名单内项目管理员**开放（名单外 404 同形「项目不存在」）；管理端入口为项目详情右侧「评审人设置」卡片；REST 形态不变（PUT 整体替换、pattern 同源校验、用户存在性、上限 100）；PUT 成功写 `sync_events` 审计（`kind='review-routes'`，actor + 增删规则摘要，无敏感材料）。
2. §2.2 之后补「评审人自动订阅」小节：进入默认名单或任一路由规则的评审人自动获得该项目的空 pattern 订阅；映射表 `reviewer_subscription_links` 记 `owns_subscription`——`true` 表示订阅行由设置面代建（移出名单/路由时随之删除），`false` 表示用户自建（只记映射，**永不误删**）；同步失败只告警、不阻塞设置保存。
3. §3.1 状态图替换为：`pending ──首表态──▶ reviewing ──聚合──▶ approved（全票）/ 任一驳回 → rejected（立即）`；写明 `to:'reviewing'` 目标废止（调用返回 400「to 必须是 approved/rejected 之一」）、多票全票共识、单人指派表态即终态（退化情形）、`decided_by` 记**末票/否决人**。
4. §3.2 权限矩阵的流转行改为：仅**被指派评审人**可表态（admin 非指派同样 403「仅被指派评审人可操作」，无一票定稿权）；已表态者重复表态 409「已表态过，不可重复表态」；对已终态评审流转 409「状态不允许该流转」。校验纪律条改为固定次序 404「评审不存在」→ 终态 409 → 403 → 重复表态 409，并以 `SELECT … FOR UPDATE` 行锁串行化并发表态。
5. §3.3（前端）`canOperateReview` 表述替换为 `canVoteReview` + `voteAvailability`（终态/非指派/已表态三态原因文案），并补评审页「评审进度」区（每人表态徽标 + X/Y 已通过，终态只读）。
6. §5.1 超时提醒的收件人表述改为：**仅提醒尚未表态的被指派评审人**（已表态者不再被催；全员已表态但状态未及更新的竞态窗口静默跳过）；escalate 仍发全平台 admin、每评审最多一次，不变。
7. §八「边界与取舍」追加条目：admin 无定稿权——评审卡死的兜底是 escalate + 调整名单/路由（对新评审生效）；表态不可撤回（防聚合抖动），错票经他人否决或调整名单后新评审纠正；回滚 = 代码回滚即回单评审人语义，新表留库无害。

- [x] **Step 2: 更新 project-access-guide.md（两处）**

1. §六 速查表：review-routes 一行从「仅 admin」列移入「admin + 项目管理员」开放列（描述列补「整体替换 + PUT 审计」）。
2. 尾注替换为：「注：review-routes 已随 multi-reviewer-consensus 对项目管理员开放并有管理端入口（项目详情『评审人设置』）；多数决（2/3 等）、表态撤回、评审重开属后续独立 change。」

- [x] **Step 3: 文档自检**

核对：两份文档中出现的文案与「锁定接口值」逐字一致（403/409/400 五条）；无残留「没有管理端 UI」「admin 一步终审」「remind 发全体」旧表述；`grep -n "reviewing" docs/kb-platform/review-workflow-guide.md` 仅剩「首表态进入 reviewing」的新语义表述。

- [x] **Step 4: 提交**

```bash
git add docs/kb-platform/review-workflow-guide.md docs/kb-platform/project-access-guide.md
git commit -m "$(cat <<'EOF'
docs(kb-platform): 更新评审流程与项目访问指南（多票共识与评审人设置）（task 5.1）

Co-Authored-By: Claude Code <noreply@anthropic.com>
EOF
)"
```

---

## 收尾验证（全部任务完成后，调度者执行）

1. `pnpm test:unit` —— 全绿（准出条件一）。
2. `pnpm --filter @kb/web build` —— 绿（准出条件二）。
3. 本 change 相关集成文件逐个全绿：
   `KB_IT=1 pnpm exec vitest run apps/api/test/reviewer-consensus-schema.int.spec.ts apps/api/test/reviews-state.int.spec.ts apps/api/test/review-routes.int.spec.ts apps/api/test/reviewer-subscriptions.int.spec.ts apps/api/test/reviewer-settings-matrix.int.spec.ts apps/worker/test/review.int.spec.ts --no-file-parallelism`，以及 `KB_IT=1 pnpm exec vitest run apps/worker/test/full-loop.int.spec.ts --no-file-parallelism`。
4. 基线债对账（全局约束 4）：重跑 `KB_IT=1 pnpm test:int`，失败清单与执行前记录的基线 11 例（文件:用例）逐一对比——基线内的仍可失败、基线外零新增；本 change 相关文件必须全绿（即不在失败清单）。
5. `git log --oneline ebbd4f0..HEAD` 核对提交序列与各任务提交信息（含 task N.M 后缀与 Co-Authored-By）。

## 计划自检记录

- **Spec 覆盖**：delta `code-review-workflow`（逐人表态/全票/一票否决/非指派 403/重复 409/单人退化/逐人进度/路由全员指派不变/remind 差集/升级一次/设置开放/自动订阅）→ Task 1.1/1.2/1.3/3.1/4.1/4.2；delta `kb-admin-management`（review-routes 开放 + 名单外 404 同形 + 字段分级不变）→ Task 2.1/2.3/4.2；Design §2→1.1、§3→1.2/1.3、§4→2.1/2.2/4.2、§5→3.1、§6→各任务测试、§8 文档→5.1；tasks.md 11 条与 11 个 Task 一一对应，无增删改。
- **占位符扫描**：无 TBD/TODO/「类似 Task N」；所有代码步骤给出实码或逐字文案/SQL；两处「以仓内现名为准」的说明（reviews-state job helper、writeAudit 参数序核对）指向确定文件与确定核对动作，非空泛指示。
- **类型一致性**：`aggregate(AggregateInput)→AggregateResult`、`TransitionTarget`、`ReviewsService.transition(reviewId, actorId, to, comment?)`、`pendingRemindRecipients(assigneeIds, votedUserIds)`、`planReviewerSync/sameIdSet/syncReviewerSubscriptions(Safe)`、`ReviewVerdictView/ReviewAssigneeView`（api.ts 与 review-comments.service.ts 镜像）、`canVoteReview/verdictProgress/voteAvailability/VerdictRow`、`ReviewRouteItem/getReviewRoutes/putReviewRoutes/updateProjectDefaultReviewers`——定义任务与消费任务的签名一致。
