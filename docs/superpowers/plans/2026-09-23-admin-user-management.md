---
change: admin-user-management
design-doc: docs/superpowers/specs/2026-09-23-admin-user-management-design.md
base-ref: fe4b09ca72392f3958c5402d2a2c36c1efcf7e54
archived-with: 2026-09-23-admin-user-management
---

# 管理员账号生命周期管理 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 管理员可在 web 管理端创建账号、重置密码、改投递邮箱、停用/启用账号；停用后登录与既有会话立即失效（401）；所有写操作落平台级审计（不含密码材料）。

**架构：** 鉴权路径改为「每请求恰好一次用户行查询」——SessionsGuard 查库写 `req.user`，RolesGuard 复用不再自查询；users 模块新增 POST/PATCH 管理端点（事务内 INSERT/UPSERT + `writeAudit(ds, null, 'user-admin', ...)`）；`sync_events.project_id` 放宽为可空以承载平台级审计；web 新增 `/users` 管理页（范式参照 ProductManageView）。

**技术栈：** NestJS（apps/api）+ TypeORM 裸 SQL（DataSource.query）+ PostgreSQL migration、bcryptjs cost 12、Vue3 + Element Plus（apps/web）、@kb/shared 纯函数规则、vitest（单测）+ KB_IT=1 supertest 集测（真实 PG kb_test + 真实 AppModule）。

**Spec：**
- 设计文档：`docs/superpowers/specs/2026-09-23-admin-user-management-design.md`（本计划的技术事实源，冲突时以 `openspec/changes/admin-user-management/specs/` delta spec 为准）
- 任务边界：`openspec/changes/admin-user-management/tasks.md`（4 组 14 项）

## 全局约束

- 产物语言 zh-CN：代码注释、错误文案、文档一律中文。
- `products/` 数据区只读；不触碰工作副本。
- bcrypt cost 恒为 12（与 seed 一致）；密码上限 72 位**显式 400 拒绝**，绝不静默截断。
- SELECT 显式列纪律：永不 `SELECT *`、永不 `SELECT u.*`；`password_hash` 永不出现在任何响应（集成用例逐字段断言）。
- 审计 detail 白名单：create 为 `{action, targetUserId, username, role}`，update 为 `{action, targetUserId, username}`；**绝不含密码、不含邮箱明文**。
- `writeAudit` 只放宽不收紧：`projectId: number → number | null`，既有 51 个调用方零改动。
- 集测一律 `KB_IT=1`、真实 PG `kb_test` 库（前置：`pnpm dev:pg` 已起 PG）。
- migration 命名惯例：`packages/db/src/migrations/1760000000008-UserAdmin.ts`，注册进 `packages/db/src/data-source.ts` 的 `migrations` 数组。
- Guard 注册顺序：`app.module.ts` 中 `APP_GUARD` 必须 SessionsGuard 先于 RolesGuard（改动时加注释锁死该不变量）。
- 每个 Task 结束提交一次 commit（信息含 `Co-Authored-By: Claude Code <noreply@anthropic.com>`）。

## 任务总览（与 tasks.md 的映射）

| 计划任务 | tasks.md 条目 | 内容 | 依赖 |
|---|---|---|---|
| Task 1 | 1.1 | migration + entity + 注册 | — |
| Task 2 | 1.2（Guard 部分） | SessionsGuard 查库 / RolesGuard 复用 | Task 1 |
| Task 3 | 1.2（登录部分）+ 1.3 | AuthService verify/me 停用校验 + auth-matrix 集测 | Task 2 |
| Task 4 | 2.4（前置） | kb-core 审计面放宽 + 'user-admin' | Task 1 |
| Task 5 | 2.1/2.2（支撑） | @kb/shared 字段规则纯函数 + 单测 | — |
| Task 6 | 2.1 | POST /admin/users | Task 1、4、5 |
| Task 7 | 2.2 | PATCH /admin/users/:id | Task 6 |
| Task 8 | 2.3 | GET /admin/users 扩展回显 | Task 6 |
| Task 9 | 2.5 | 错误面 + 审计断言补全、集测收口 | Task 6–8 |
| Task 10 | 3.1 | web api.ts 用户管理调用 | Task 8 |
| Task 11 | 3.2 + 3.3 | UserManageView + 路由 + 导航 | Task 10 |
| Task 12 | 4.1 | 手工 E2E：建 3 个账号并登录验证 | Task 11 |
| Task 13 | 4.2 | 全量回归 test:unit / test:int / smoke | Task 1–11 |
| Task 14 | 4.3 | 文档：docs/kb-platform/ 账号管理说明 | Task 1–11 |

---

### Task 1：migration `1760000000008-UserAdmin`（tasks 1.1）

**Files:**
- Create: `packages/db/src/migrations/1760000000008-UserAdmin.ts`
- Modify: `packages/db/src/data-source.ts`（import + `migrations` 数组）
- Modify: `packages/db/src/entities/user.entity.ts`（补 `disabled` 列映射）

**Interfaces:**
- Produces: 数据库列 `users.disabled boolean NOT NULL DEFAULT false`；`sync_events.project_id` 可空（FK 保留）。后续 Task 2/6/7 的 SQL 直接依赖这两个 schema 事实。
- Produces: `UserEntity.disabled!: boolean`（防 dev `KB_DB_SYNCHRONIZE=true` 逃生门把不在 entity 里的列当多余列删掉）。

- [x] **Step 1：写 migration 文件**

```typescript
import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * admin-user-management：管理员账号生命周期管理。
 * 1. users.disabled：停用位。旧行默认 false = 现状语义（代码先于数据兼容，无需回填）。
 * 2. sync_events.project_id 放宽为可空：平台级审计（kind='user-admin' 的账号管理事件）
 *    没有项目归属；FK 保留（有值时仍必须指向真行）。项目时间线按 project_id 过滤，
 *    NULL 行天然不出现在任何项目视图——正是平台级事件的正确归宿。
 */
export class UserAdmin1760000000008 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN disabled BOOLEAN NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE sync_events ALTER COLUMN project_id DROP NOT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // 回滚前置（人工处置，见设计文档 §2）：先把 NULL 行 UPDATE 回某个项目或删除，否则 SET NOT NULL 失败
    await q.query(`ALTER TABLE sync_events ALTER COLUMN project_id SET NOT NULL`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS disabled`);
  }
}
```

- [x] **Step 2：注册进 data-source.ts**

在 `packages/db/src/data-source.ts` 顶部 import 区（`1760000000007` 之后）追加：

```typescript
import { UserAdmin1760000000008 } from './migrations/1760000000008-UserAdmin';
```

`migrations` 数组末尾追加 `, UserAdmin1760000000008`。

- [x] **Step 3：UserEntity 补列**

`packages/db/src/entities/user.entity.ts` 的 `role` 列之后追加：

```typescript
  /** 停用位（admin-user-management）：true = 登录与既有会话都被 401 拒绝 */
  @Column({ type: 'boolean', default: false }) disabled!: boolean;
```

- [x] **Step 4：跑通迁移（先起 dev PG）**

Run: `pnpm dev:pg && pnpm migrate`
Expected: 输出含 `1760000000008-UserAdmin` 执行成功（`Migration ... has been executed successfully`），退出码 0。

- [x] **Step 5：验证 up→down→up 干净可逆（趁现在还没有 NULL 审计行）**

Run: `pnpm --filter @kb/db migration:revert && pnpm migrate`
Expected: revert 成功（撤掉 disabled 列、恢复 NOT NULL），再次 migrate 成功。此时库里无 `kind='user-admin'` 行，`SET NOT NULL` 不会因 NULL 行失败。

- [x] **Step 6：Commit**

```bash
git add packages/db/src/migrations/1760000000008-UserAdmin.ts packages/db/src/data-source.ts packages/db/src/entities/user.entity.ts
git commit -m "feat(db): users 加 disabled 停用位、sync_events.project_id 放宽可空（平台级审计）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 2：SessionsGuard 查库 + RolesGuard 复用（tasks 1.2 Guard 部分）

**Files:**
- Modify: `apps/api/src/auth/sessions.guard.ts`（整文件重写）
- Modify: `apps/api/src/auth/roles.guard.ts`（整文件重写）
- Modify: `apps/api/src/app.module.ts:44-45`（顺序注释）
- Test: `apps/api/test/auth-matrix.int.spec.ts`（追加用例）

**Interfaces:**
- Produces: `SessionUser`（`export interface SessionUser { id: number; username: string; role: 'admin' | 'user' }`，定义在 sessions.guard.ts）——Task 7 的 `UsersService.update(id, body, actor: SessionUser)` 与 users.controller 都 import 它。
- Produces: `req.user: SessionUser`（SessionsGuard 对所有非 `@Public` 已登录请求填充；RolesGuard 只读不再查库）。
- Consumes: `DATA_SOURCE`（`../bootstrap/data-source.provider`，Nest 注入，auth-matrix 的 TestModule 已提供该 provider）。

- [x] **Step 1：先写失败测试（auth-matrix 追加停用会话用例）**

`apps/api/test/auth-matrix.int.spec.ts` 的 beforeAll 中，INSERT users 语句改为（新增第三个用户，密码 cost 4 与既有夹具一致）：

```typescript
    await ds.query(`INSERT INTO users (username, password_hash, role, disabled) VALUES
      ('it-admin', $1, 'admin', false), ('it-user', $2, 'user', false), ('it-disabled', $3, 'user', true)`,
      [await bcrypt.hash('pw-admin', 4), await bcrypt.hash('pw-user', 4), await bcrypt.hash('pw-disabled', 4)]);
```

文件末尾（最后一个 `it(...)` 之后）追加两个用例：

```typescript
  it('停用账号的既有会话 → 401「账号已停用」；启用后同一会话恢复', async () => {
    // 停用前先拿 it-user 的会话（userCookie 是 beforeAll 里登录拿到的）
    expect((await request(app.getHttpServer()).get('/matrix/user').set('Cookie', userCookie)).status).toBe(200);
    await ds.query(`UPDATE users SET disabled=true WHERE username='it-user'`);
    const r = await request(app.getHttpServer()).get('/matrix/user').set('Cookie', userCookie);
    expect(r.status).toBe(401);
    expect(JSON.stringify(r.body)).toContain('停用');
    // @Roles 路由同样被拦（RolesGuard 复用 req.user，SessionsGuard 已 401 则不到 RolesGuard）
    expect((await request(app.getHttpServer()).post('/matrix/admin-only').set('Cookie', userCookie)).status).toBe(401);
    // 启用恢复：同一 cookie（session 行未被销毁）重新可用
    await ds.query(`UPDATE users SET disabled=false WHERE username='it-user'`);
    expect((await request(app.getHttpServer()).get('/matrix/user').set('Cookie', userCookie)).status).toBe(200);
  });

  it('用户行被删 → 既有会话 401「登录已失效」', async () => {
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-disabled', password: 'pw-disabled' });
    // it-disabled 建出来就是停用的：登录被拒，无法拿会话——本用例改用临时用户验证「行缺失」分支
    expect(login.status).toBe(401);
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('it-temp', $1, 'user')`, [await bcrypt.hash('pw-temp', 4)]);
    const c = (await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-temp', password: 'pw-temp' })).headers['set-cookie'][0].split(';')[0];
    await ds.query(`DELETE FROM users WHERE username='it-temp'`);
    const r = await request(app.getHttpServer()).get('/matrix/user').set('Cookie', c);
    expect(r.status).toBe(401);
    expect(JSON.stringify(r.body)).toContain('登录已失效');
  });
```

- [x] **Step 2：跑测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism`（仓库根执行；下同）
Expected: FAIL——新用例得 200 而非 401（当前 SessionsGuard 不查库，停用/删行不生效）。若 PG 未起，先 `pnpm dev:pg`。

- [x] **Step 3：重写 SessionsGuard**

`apps/api/src/auth/sessions.guard.ts` 整文件替换为：

```typescript
import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { IS_PUBLIC_KEY } from './public.decorator';

/** SessionsGuard 查库后挂到 req.user 的用户行（RolesGuard 与控制器只读它，不再二次查库） */
export interface SessionUser {
  id: number;
  username: string;
  role: 'admin' | 'user';
}

/**
 * 会话闸（design §3「每请求恰好一次用户查询」）：
 * - @Public 直放（不查库）；
 * - session 无 userId → 401「未登录」；
 * - 用户行缺失（被删）→ 401「登录已失效」；
 * - disabled → 401「账号已停用」——「停用后既有会话立即失效」由这里承担，不依赖任何失效广播；
 * - 通过 → req.user = {id, username, role}。
 * 查询数核算：@Roles 路由 1→1（RolesGuard 的查询挪到了这里）；非 @Roles 用户侧路由 0→1（主键查询）。
 */
@Injectable()
export class SessionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;
    const req = ctx.switchToHttp().getRequest();
    if (!req.session?.userId) throw new HttpException('未登录', HttpStatus.UNAUTHORIZED);
    const rows: Array<SessionUser & { disabled: boolean }> = await this.ds.query(
      'SELECT id, username, role, disabled FROM users WHERE id=$1',
      [req.session.userId],
    );
    const user = rows[0];
    if (!user) throw new HttpException('登录已失效', HttpStatus.UNAUTHORIZED);
    if (user.disabled) throw new HttpException('账号已停用', HttpStatus.UNAUTHORIZED);
    req.user = { id: user.id, username: user.username, role: user.role };
    return true;
  }
}
```

- [x] **Step 4：重写 RolesGuard（删自有查询，复用 req.user）**

`apps/api/src/auth/roles.guard.ts` 整文件替换为：

```typescript
import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from './roles.decorator';
import type { SessionUser } from './sessions.guard';

/**
 * 角色闸：只读 SessionsGuard 挂上的 req.user（design §3），不再自行查库。
 * 防御性：req.user 缺失理论上不可达（SessionsGuard 先注册且必写 req.user 或抛 401），
 * 但若 guard 顺序被后人改坏，这里按未登录 401 失败关闭，而不是放行。
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Array<'admin' | 'user'>>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!required?.length) return true;
    const req = ctx.switchToHttp().getRequest();
    const user = req.user as SessionUser | undefined;
    if (!user) throw new HttpException('未登录', HttpStatus.UNAUTHORIZED);
    if (!required.includes(user.role)) throw new HttpException('需要管理员权限', HttpStatus.FORBIDDEN);
    return true;
  }
}
```

- [x] **Step 5：app.module.ts 锁死顺序注释**

`apps/api/src/app.module.ts` providers 两行改为：

```typescript
    { provide: APP_GUARD, useClass: SessionsGuard },   // 未登录/停用/删号 401（必须先于 RolesGuard：见下）
    // 顺序不变量：RolesGuard 复用 SessionsGuard 写入的 req.user，不自行查库——
    // 调换顺序会让 RolesGuard 面对空 req.user 而全线 401（防御性失败关闭）。
    { provide: APP_GUARD, useClass: RolesGuard },       // 非 admin 403
```

- [x] **Step 6：跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism`
Expected: PASS（新增 2 例 + 既有矩阵全绿——RolesGuard 改为复用 req.user 后 `user → 403`、`admin → 200` 不变）。

- [x] **Step 7：Commit**

```bash
git add apps/api/src/auth/sessions.guard.ts apps/api/src/auth/roles.guard.ts apps/api/src/app.module.ts apps/api/test/auth-matrix.int.spec.ts
git commit -m "feat(auth): SessionsGuard 每请求查库校验停用，RolesGuard 复用 req.user 不再自查询

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 3：登录路径停用校验 + me() 同步校验（tasks 1.2 登录部分 + 1.3）

**Files:**
- Modify: `apps/api/src/auth/auth.service.ts`（verify/me 两个方法）
- Test: `apps/api/test/auth-matrix.int.spec.ts`（追加登录路径用例）

**Interfaces:**
- Consumes: Task 1 的 `users.disabled` 列。
- Produces: `verify()` 对「密码正确但停用」的账号抛 `401「账号已停用」`（文案只对持正确口令的人可见）；`me()` 对停用用户 401。

- [x] **Step 1：先写失败测试**

auth-matrix 末尾追加：

```typescript
  it('停用账号登录：密码正确 → 401 文案含「停用」；密码错误 → 通用文案（枚举面收敛在验密之后）', async () => {
    const ok = await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-disabled', password: 'pw-disabled' });
    expect(ok.status).toBe(401);
    expect(JSON.stringify(ok.body)).toContain('停用');
    const bad = await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-disabled', password: 'wrong-pw' });
    expect(bad.status).toBe(401);
    expect(JSON.stringify(bad.body)).not.toContain('停用');   // 密码不对时仍是统一文案，不泄露账号状态
  });

  it('/auth/me 对停用账号 → 401（防御性双闸：SessionsGuard 已拦，me 自身再校验）', async () => {
    const c = (await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-user', password: 'pw-user' })).headers['set-cookie'][0].split(';')[0];
    await ds.query(`UPDATE users SET disabled=true WHERE username='it-user'`);
    expect((await request(app.getHttpServer()).get('/auth/me').set('Cookie', c)).status).toBe(401);
    await ds.query(`UPDATE users SET disabled=false WHERE username='it-user'`);
    expect((await request(app.getHttpServer()).get('/auth/me').set('Cookie', c)).status).toBe(200);
  });
```

- [x] **Step 2：跑测试确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism`
Expected: FAIL——第一个用例：当前停用账号用正确密码能登录成功（200）。

- [x] **Step 3：改 AuthService.verify**

`apps/api/src/auth/auth.service.ts` 的 `verify` 方法替换为（SELECT 加 `disabled`，密码验对后再判停用）：

```typescript
  async verify(username: string, password: string): Promise<{ id: number; username: string; role: 'admin' | 'user' }> {
    const rows: Array<{ id: number; username: string; role: 'admin' | 'user'; password_hash: string; disabled: boolean }> =
      await this.ds.query('SELECT id, username, role, password_hash, disabled FROM users WHERE username=$1', [username]);
    const user = rows[0];
    // 统一 401，不区分"用户不存在/密码错误"，避免用户名枚举
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpException('用户名或密码错误', HttpStatus.UNAUTHORIZED);
    }
    // 密码已验对才明示停用：文案只对持正确口令的人可见（spec 场景要求明示；内部平台接受该轻微枚举面）
    if (user.disabled) throw new HttpException('账号已停用', HttpStatus.UNAUTHORIZED);
    return { id: user.id, username: user.username, role: user.role };
  }
```

- [x] **Step 4：改 AuthService.me**

`me` 方法替换为（同步校验，防御性双闸——SessionsGuard 已在前面拦掉，这里兜 session 直连场景）：

```typescript
  /** /auth/me：按 session 中的 userId 取当前用户（不依赖 @Roles 路由才填充的 req.user） */
  async me(userId: number): Promise<{ id: number; username: string; role: 'admin' | 'user' }> {
    const rows: Array<{ id: number; username: string; role: 'admin' | 'user'; disabled: boolean }> = await this.ds.query(
      'SELECT id, username, role, disabled FROM users WHERE id=$1',
      [userId],
    );
    if (!rows[0]) throw new HttpException('登录已失效', HttpStatus.UNAUTHORIZED);
    if (rows[0].disabled) throw new HttpException('账号已停用', HttpStatus.UNAUTHORIZED);
    return { id: rows[0].id, username: rows[0].username, role: rows[0].role };
  }
```

- [x] **Step 5：跑测试确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism`
Expected: PASS（全部用例含 Task 2 的 4 个新用例）。

- [x] **Step 6：Commit**

```bash
git add apps/api/src/auth/auth.service.ts apps/api/test/auth-matrix.int.spec.ts
git commit -m "feat(auth): 登录与 /auth/me 拒绝停用账号（401 账号已停用）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 4：kb-core 审计面放宽 + kind 'user-admin'（tasks 2.4 前置）

**Files:**
- Modify: `packages/kb-core/src/audit.ts`
- Modify: `packages/kb-core/src/index.ts`（追加导出 `AuditKind`）
- Test: `packages/kb-core/src/audit.spec.ts`（追加用例）

**Interfaces:**
- Produces: `export type AuditKind = ... | 'user-admin'`；`writeAudit(ds: DataSource | EntityManager, projectId: number | null, kind: AuditKind, status, detail)`。
- 关键兼容点：第一参放宽为 `DataSource | EntityManager`，使 Task 6/7 能在**事务内**写审计（`this.ds.transaction(async (mgr) => writeAudit(mgr, ...))`），保证「业务写 + 审计」同事务原子。既有 51 个调用方传 `DataSource` 不受影响；`apps/worker/src/sync/audit.ts` 的 re-export 自动继承新签名。

- [x] **Step 1：先写失败测试**

`packages/kb-core/src/audit.spec.ts` 的 describe 内追加：

```typescript
  it("projectId=null 被接受：平台级审计（kind='user-admin'）落 NULL 行", async () => {
    const { ds, query } = makeDs();

    await writeAudit(ds, null, 'user-admin', 'ok', { action: 'create', targetUserId: 3, username: 'a', role: 'user' });

    expect(query).toHaveBeenCalledWith(
      'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
      [null, 'user-admin', 'ok', JSON.stringify({ action: 'create', targetUserId: 3, username: 'a', role: 'user' })],
    );
  });
```

- [x] **Step 2：跑测试确认失败**

Run: `pnpm vitest run packages/kb-core/src/audit.spec.ts`
Expected: FAIL——TS 编译错误：`number | null` 不能赋给 `number`、`'user-admin'` 不在 kind 联合中（vitest 报 transform/类型错或用例抛错）。

- [x] **Step 3：改 audit.ts**

`packages/kb-core/src/audit.ts` 整文件替换为：

```typescript
import type { DataSource, EntityManager } from 'typeorm';

/**
 * sync_events.kind 的合法取值（写侧收口）。'user-admin'：管理员账号生命周期事件
 * （admin-user-management）——平台级、无项目归属（projectId 传 null）。
 */
export type AuditKind =
  // 'impact'：影响面编排自己的事件（如下游 notify/review 的投递重放/去重）。
  // 为什么不用 'watch'/'notify'/'review'：那条审计描述的既不是代码同步也不是某一条链路的产物，
  // 而是「impact 对下游做了什么决策」；用别的 kind 会让时间线归因错位。
  // 'qa'/'mcp'：问答与 MCP 访问的事件（ai-qa-and-mcp 追加）。
  | 'svn' | 'index' | 'cred' | 'watch' | 'notify' | 'review' | 'ai' | 'impact' | 'qa' | 'mcp'
  // 'user-admin'：账号管理写操作（create/reset-password/set-email/disable/enable）。
  // detail 白名单 {action, targetUserId, username[, role]}，绝不含密码材料。
  | 'user-admin';

/** sync_events：全程审计单一事实源。detail 一律不落明文密码/完整证书。 */
export async function writeAudit(
  // DataSource | EntityManager：事务内的调用方传 mgr（业务写与审计同事务原子），传 DataSource 照旧
  ds: DataSource | EntityManager,
  // null = 平台级事件（无项目归属；依赖 sync_events.project_id 可空迁移 1760000000008）
  projectId: number | null,
  kind: AuditKind,
  status: 'ok' | 'error' | 'info',
  detail: Record<string, unknown>,
): Promise<void> {
  await ds.query(
    'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
    [projectId, kind, status, JSON.stringify(detail)],
  );
}
```

`packages/kb-core/src/index.ts` 的 `export { writeAudit } from './audit';` 一行改为：

```typescript
export { writeAudit, type AuditKind } from './audit';
```

- [x] **Step 4：跑测试确认通过（含全仓单测回归）**

Run: `pnpm vitest run packages/kb-core/src/audit.spec.ts && pnpm test:unit`
Expected: PASS（新用例 + 既有 writeAudit 用例 + 全仓单测无回归——类型只放宽）。

- [x] **Step 5：Commit**

```bash
git add packages/kb-core/src/audit.ts packages/kb-core/src/index.ts packages/kb-core/src/audit.spec.ts
git commit -m "feat(kb-core): writeAudit 支持 projectId=null 平台级审计与 kind=user-admin（事务内可写）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 5：字段规则纯函数 @kb/shared（tasks 2.1/2.2 支撑，含单测）

**Files:**
- Create: `packages/shared/src/user-rules.ts`
- Modify: `packages/shared/src/index.ts`（追加 `export * from './user-rules';`）
- Test: `packages/shared/src/user-rules.spec.ts`

**Interfaces:**
- Produces（Task 6/7 的 api 校验包装与 Task 11 的 web 前端校验共用这一份——「前端镜像服务端规则」用**同源**代替镜像，杜绝两套规则漂移；先例是 review-routes 的 `isValidPattern` 同在 @kb/shared）：
  - `USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/`、`USERNAME_MIN = 3`、`USERNAME_MAX = 64`
  - `PASSWORD_MIN = 8`、`PASSWORD_MAX = 72`（bcrypt 输入上限，超出须显式拒绝）
  - `EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/`、`EMAIL_MAX = 256`（user_notify_prefs.address 列宽）
  - `isValidUsername(v: string): boolean` / `isValidPassword(v: string): boolean` / `isValidEmail(v: string): boolean`

- [x] **Step 1：先写测试**

Create `packages/shared/src/user-rules.spec.ts`：

```typescript
import { describe, expect, it } from 'vitest';
import { EMAIL_MAX, isValidEmail, isValidPassword, isValidUsername } from './user-rules';

/** 用户管理字段规则（design §4.1）：与 api/web 两端共用，规则错了两端一起错，故钉死边界值。 */
describe('用户字段规则', () => {
  it('用户名：3–64 位、字母数字开头、后续 [A-Za-z0-9._-]', () => {
    expect(isValidUsername('abc')).toBe(true);
    expect(isValidUsername('a.b-c_d')).toBe(true);
    expect(isValidUsername('A9._-z')).toBe(true);
    expect(isValidUsername('ab')).toBe(false);            // 太短
    expect(isValidUsername('-abc')).toBe(false);          // 符号开头
    expect(isValidUsername('.abc')).toBe(false);          // 符号开头
    expect(isValidUsername('ab c')).toBe(false);          // 空格
    expect(isValidUsername('a'.repeat(64))).toBe(true);
    expect(isValidUsername('a'.repeat(65))).toBe(false);  // 太长
    expect(isValidUsername('张三')).toBe(false);           // 非 ASCII
  });

  it('密码：8–72 位（72 是 bcrypt 输入上限，超出显式拒绝）', () => {
    expect(isValidPassword('12345678')).toBe(true);
    expect(isValidPassword('1234567')).toBe(false);
    expect(isValidPassword('x'.repeat(72))).toBe(true);
    expect(isValidPassword('x'.repeat(73))).toBe(false);  // 静默截断会让前 72 位相同的密码撞库
  });

  it('邮箱：宽松形状 + 长度上限 256', () => {
    expect(isValidEmail('a@b.c')).toBe(true);
    expect(isValidEmail('first.last@sub.example.com')).toBe(true);
    expect(isValidEmail('b@example')).toBe(false);        // 无点号域
    expect(isValidEmail('a b@example.com')).toBe(false);  // 空白
    expect(isValidEmail('@example.com')).toBe(false);
    expect(isValidEmail(`${'a'.repeat(EMAIL_MAX)}@x.y`)).toBe(false);   // 超长
  });
});
```

- [x] **Step 2：跑测试确认失败**

Run: `pnpm vitest run packages/shared/src/user-rules.spec.ts`
Expected: FAIL——模块不存在（Cannot find module './user-rules'）。

- [x] **Step 3：实现**

Create `packages/shared/src/user-rules.ts`：

```typescript
/**
 * 用户管理字段的形状规则（admin-user-management，design §4.1）。
 * api 的 UsersService（400 中文错误包装）与 web 的 UserManageView（即时反馈）共用这一份——
 * 「前端镜像服务端校验」最容易漂移成两套规则，这里用同源代替镜像（先例：isValidPattern）。
 */
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 64;
export const PASSWORD_MIN = 8;
/** bcrypt 输入上限：超出必须显式拒绝——bcrypt 只取前 72 字节，静默截断会让「前 72 位相同的密码」撞库 */
export const PASSWORD_MAX = 72;
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** user_notify_prefs.address 列宽（VARCHAR(256)） */
export const EMAIL_MAX = 256;

export function isValidUsername(v: string): boolean {
  return v.length >= USERNAME_MIN && v.length <= USERNAME_MAX && USERNAME_RE.test(v);
}

export function isValidPassword(v: string): boolean {
  return v.length >= PASSWORD_MIN && v.length <= PASSWORD_MAX;
}

export function isValidEmail(v: string): boolean {
  return v.length <= EMAIL_MAX && EMAIL_RE.test(v);
}
```

`packages/shared/src/index.ts` 末尾追加：

```typescript
export * from './user-rules';
```

- [x] **Step 4：跑测试确认通过**

Run: `pnpm vitest run packages/shared/src/user-rules.spec.ts`
Expected: PASS。

- [x] **Step 5：Commit**

```bash
git add packages/shared/src/user-rules.ts packages/shared/src/user-rules.spec.ts packages/shared/src/index.ts
git commit -m "feat(shared): 用户名/密码/邮箱字段规则纯函数（api/web 同源校验）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 6：POST /admin/users 创建账号（tasks 2.1）

**Files:**
- Create: `apps/api/src/users/users.validation.ts`（服务端 400 中文错误包装）
- Modify: `apps/api/src/users/users.service.ts`（`UserAdminItem` 接口 + `create()`）
- Modify: `apps/api/src/users/users.controller.ts`（`@Post`）
- Test: `apps/api/test/users-admin.int.spec.ts`（新文件，本任务建骨架 + POST 段）

**Interfaces:**
- Consumes: Task 4 的 `writeAudit(mgr, null, 'user-admin', ...)`；Task 5 的 `isValid*`；Task 1 的两列 schema。
- Produces: `UserAdminItem { id: number; username: string; role: UserRole; email: string | null; disabled: boolean }`（users.service.ts 导出；Task 8 的 list()、Task 10 的 web api.ts 同形）。
- Produces: `create(body: unknown): Promise<UserAdminItem>`——校验失败 400（BadRequestException），重名 409（ConflictException「用户名已存在」）。
- Produces: `assertUsername/assertPassword/assertEmail/assertRole`（users.validation.ts，Task 7 复用）。

- [x] **Step 1：先写校验包装**

Create `apps/api/src/users/users.validation.ts`：

```typescript
import { BadRequestException } from '@nestjs/common';
import type { UserRole } from '@kb/shared';
import { isValidEmail, isValidPassword, isValidUsername, USERNAME_MAX, USERNAME_MIN } from '@kb/shared';

/**
 * 管理端用户写接口的入参校验（design §4.1/§4.2）：形状规则来自 @kb/shared 的 user-rules
 * （与 web 同源），这里只负责把「不合法」翻成 400 中文错误。服务端是唯一闸口，前端校验仅为体验。
 */
export function assertUsername(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('username 必须是字符串');
  if (value.length < USERNAME_MIN || value.length > USERNAME_MAX) {
    throw new BadRequestException(`用户名长度需在 ${USERNAME_MIN}–${USERNAME_MAX} 位之间`);
  }
  if (!isValidUsername(value)) throw new BadRequestException('用户名须以字母或数字开头，后续仅限字母数字 . _ -');
  return value;
}

export function assertPassword(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('password 必须是字符串');
  if (!isValidPassword(value)) throw new BadRequestException('密码长度需在 8–72 位之间（72 为 bcrypt 上限）');
  return value;
}

export function assertEmail(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('email 必须是字符串');
  if (value.length > 256) throw new BadRequestException('邮箱过长（上限 256 字符）');
  if (!isValidEmail(value)) throw new BadRequestException('邮箱格式不正确');
  return value;
}

export function assertRole(value: unknown): UserRole {
  if (value === undefined) return 'user';   // 缺省 user
  if (value !== 'admin' && value !== 'user') throw new BadRequestException("role 仅支持 'admin' 或 'user'");
  return value;
}
```

- [x] **Step 2：建集测文件（先写失败的 POST 段）**

Create `apps/api/test/users-admin.int.spec.ts`（骨架仿 subscriptions.int.spec.ts：真实 PG kb_test + 真实 AppModule，全局两 guard 生效）：

```typescript
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * 用户生命周期管理 API（集成，design §8）：真实 PG(kb_test) + 真实 AppModule
 * （全局 SessionsGuard/RolesGuard 生效，覆盖 401/403 面）。
 * 前缀 it-uadm-：afterAll 按前缀清理用户（prefs/subscriptions 级联）与平台级审计行。
 */
d('用户生命周期管理 API（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let userCookie: string;

  const req = () => request(app.getHttpServer());
  const get = (p: string, c?: string) => (c ? req().get(p).set('Cookie', c) : req().get(p));
  const post = (p: string, body: unknown, c?: string) => req().post(p).set('Cookie', c ?? '').send(body as object);
  const patch = (p: string, body: unknown, c: string) => req().patch(p).set('Cookie', c).send(body as object);

  /** 登录成功返回 cookie；不 expect 状态（有的用例故意用错误密码） */
  const login = async (u: string, p: string): Promise<{ status: number; cookie: string; body: unknown }> => {
    const r = await req().post('/auth/login').send({ username: u, password: p });
    return { status: r.status, cookie: r.headers['set-cookie']?.[0]?.split(';')[0] ?? '', body: r.body };
  };

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    // 夹具用户幂等（重复跑集测不炸）；disabled 强制归零，防上轮失败残留把登录卡死
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-uadm-admin', $1, 'admin'), ('it-uadm-user', $2, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, disabled = false`,
      [await bcrypt.hash('pw-admin', 4), await bcrypt.hash('pw-user', 4)],
    );

    app = await NestFactory.create(AppModule, { logger: false });
    app.use(
      session({
        name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
        store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
        cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: SESSION_TTL_MS },
      }),
    );
    await app.init();
    adminCookie = (await login('it-uadm-admin', 'pw-admin')).cookie;
    userCookie = (await login('it-uadm-user', 'pw-user')).cookie;
  });

  afterAll(async () => {
    await app?.close();
    // 平台级审计行 project_id 为 NULL、不随用户级联：按 detail 用户名前缀清
    await ds?.query(`DELETE FROM sync_events WHERE kind='user-admin' AND detail->>'username' LIKE 'it-uadm-%'`);
    await ds?.query(`DELETE FROM users WHERE username LIKE 'it-uadm-%'`);   // prefs/subscriptions 级联删除
    await ds?.destroy();
  });

  describe('POST /admin/users', () => {
    it('admin 创建 → 201 回五字段（无 password_hash），新账号立即可登录', async () => {
      const r = await post('/admin/users', { username: 'it-uadm-alice', password: 'alice-pw-123', email: 'alice@example.com' }, adminCookie);
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ username: 'it-uadm-alice', role: 'user', email: 'alice@example.com', disabled: false });
      expect(r.body.id).toBeGreaterThan(0);
      expect(Object.keys(r.body).sort()).toEqual(['disabled', 'email', 'id', 'role', 'username']);   // 安全面：字段白名单
      expect(JSON.stringify(r.body)).not.toContain('$2');   // bcrypt 前缀不得出网
      expect((await login('it-uadm-alice', 'alice-pw-123')).status).toBe(200);
    });

    it('指定 role=admin 生效；邮箱同时落 user_notify_prefs(kind=email)', async () => {
      const r = await post('/admin/users', { username: 'it-uadm-bob', password: 'bob-pw-12345', email: 'bob@example.com', role: 'admin' }, adminCookie);
      expect(r.status).toBe(201);
      expect(r.body.role).toBe('admin');
      const rows = await ds.query(
        `SELECT p.address FROM user_notify_prefs p JOIN users u ON u.id=p.user_id WHERE u.username='it-uadm-bob' AND p.kind='email'`);
      expect(rows[0]?.address).toBe('bob@example.com');
    });

    it('user 角色 → 403；未登录 → 401；均无副作用', async () => {
      expect((await post('/admin/users', { username: 'it-uadm-nope1', password: 'long-enough-pw', email: 'n1@example.com' }, userCookie)).status).toBe(403);
      expect((await post('/admin/users', { username: 'it-uadm-nope2', password: 'long-enough-pw', email: 'n2@example.com' })).status).toBe(401);
      const n = (await ds.query(`SELECT count(*)::int AS n FROM users WHERE username LIKE 'it-uadm-nope%'`))[0].n;
      expect(n).toBe(0);
    });

    it('重名 → 409「用户名已存在」', async () => {
      const r = await post('/admin/users', { username: 'it-uadm-alice', password: 'another-pw-1', email: 'a2@example.com' }, adminCookie);
      expect(r.status).toBe(409);
    });

    it.each([
      ['短密码', { username: 'it-uadm-bad1', password: '1234567', email: 'b@example.com' }],
      ['超 72 位密码', { username: 'it-uadm-bad2', password: 'x'.repeat(73), email: 'b@example.com' }],
      ['坏邮箱（域无点号）', { username: 'it-uadm-bad3', password: 'long-enough-pw', email: 'b@example' }],
      ['坏用户名（- 开头）', { username: '-bad-name', password: 'long-enough-pw', email: 'b@example.com' }],
      ['坏用户名（2 位）', { username: 'ab', password: 'long-enough-pw', email: 'b@example.com' }],
      ['非法 role', { username: 'it-uadm-bad4', password: 'long-enough-pw', email: 'b@example.com', role: 'superroot' }],
    ])('形状非法 → 400：%s', async (_label, body) => {
      const r = await post('/admin/users', body, adminCookie);
      expect(r.status).toBe(400);
    });
  });
});
```

- [x] **Step 3：跑集测确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/users-admin.int.spec.ts --no-file-parallelism`
Expected: FAIL——POST /admin/users 404（路由不存在）。

- [x] **Step 4：实现 service.create + controller**

`apps/api/src/users/users.service.ts`：顶部 import 区改为（新增 bcrypt、writeAudit、UserRole 已有则不重复）：

```typescript
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import type { UserRole } from '@kb/shared';
import { writeAudit } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { assertEmail, assertPassword, assertRole, assertUsername } from './users.validation';
```

`UserBrief` 接口下方新增（本任务不动 `UserBrief`/`list`——那是 Task 8 的事）：

```typescript
/** 管理端用户条目（design §4.3）：list/create/update 的统一出口形状，**不含 password_hash** */
export interface UserAdminItem {
  id: number;
  username: string;
  role: UserRole;
  /** 投递邮箱（user_notify_prefs kind='email' 的 address）；未配置 → null */
  email: string | null;
  /** 停用位：true = 登录与既有会话都被 401 拒绝 */
  disabled: boolean;
}
```

`UsersService` 类内（`list` 方法之后）新增：

```typescript
  /**
   * POST /admin/users：创建账号（design §4.1）。事务体 = INSERT users + UPSERT 邮箱偏好 + 平台级审计。
   * 重名依赖 users.username 唯一约束的 23505 兜底（先查后插存在竞态，约束才是唯一权威）。
   */
  async create(body: unknown): Promise<UserAdminItem> {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('请求体必须是对象');
    const raw = body as Record<string, unknown>;
    const username = assertUsername(raw.username);
    const password = assertPassword(raw.password);
    const email = assertEmail(raw.email);
    const role = assertRole(raw.role);

    const hash = await bcrypt.hash(password, 12);   // 与 seed 相同 cost
    try {
      return await this.ds.transaction(async (mgr) => {
        const rows = (await mgr.query(
          `INSERT INTO users (username, password_hash, role) VALUES ($1,$2,$3) RETURNING id, username, role`,
          [username, hash, role],
        )) as Array<{ id: number; username: string; role: UserRole }>;
        const user = rows[0];
        await mgr.query(
          `INSERT INTO user_notify_prefs (user_id, kind, address) VALUES ($1,'email',$2)
           ON CONFLICT (user_id, kind) DO UPDATE SET address = EXCLUDED.address, updated_at = now()`,
          [user.id, email],
        );
        await writeAudit(mgr, null, 'user-admin', 'ok', { action: 'create', targetUserId: user.id, username, role });
        return { id: user.id, username: user.username, role: user.role, email, disabled: false };
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('用户名已存在');
      throw e;
    }
  }
```

`apps/api/src/users/users.controller.ts`：import 行与类体改为：

```typescript
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { UsersService, type UserAdminItem } from './users.service';

/**
 * 管理端用户管理。挂 `admin/`，全类 `@Roles('admin')`（未登录 401 由全局 SessionsGuard 兜）。
 * 安全面：所有出口形状均为 UserAdminItem——显式列，永不回 password_hash。
 */
@Controller('admin/users')
@Roles('admin')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** GET /admin/users?q=<关键词>：模糊检索（email/disabled 扩展见 list） */
  @Get()
  list(@Query('q') q?: string) {
    return this.users.list(q);
  }

  /** POST /admin/users：创建账号（校验/事务/审计在 service，design §4.1） */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: unknown): Promise<UserAdminItem> {
    return this.users.create(dto);
  }
}
```

（`list` 的返回类型注解本步先删掉 `Promise<UserBrief[]>`、改回推断——Task 8 会把 list 统一为 `UserAdminItem[]`；`UserBrief` import 相应从 controller 移除。）

- [x] **Step 5：跑集测确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/users-admin.int.spec.ts --no-file-parallelism`
Expected: PASS（POST 段全部用例）。

- [x] **Step 6：Commit**

```bash
git add apps/api/src/users/users.validation.ts apps/api/src/users/users.service.ts apps/api/src/users/users.controller.ts apps/api/test/users-admin.int.spec.ts
git commit -m "feat(api): POST /admin/users 创建账号（校验/409/事务 UPSERT 邮箱/user-admin 审计）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 7：PATCH /admin/users/:id 部分更新（tasks 2.2）

**Files:**
- Modify: `apps/api/src/users/users.service.ts`（`update()` + 私有 `one()`）
- Modify: `apps/api/src/users/users.controller.ts`（`@Patch`）
- Test: `apps/api/test/users-admin.int.spec.ts`（追加 PATCH 段）

**Interfaces:**
- Consumes: Task 2 的 `SessionUser`（controller 从 `req.user` 取 actor）；Task 6 的 `assertPassword/assertEmail`、`writeAudit`、`UserAdminItem`。
- Produces: `update(id: number, body: unknown, actor: SessionUser): Promise<UserAdminItem>`——password/email/disabled 部分更新；空 body 400「无可更新字段」；停用自身 400；目标不存在 404「用户不存在」；**不接受 username/role 修改**（body 里带也忽略）。审计 action ∈ `reset-password | set-email | disable | enable`。

- [x] **Step 1：先写失败的 PATCH 集测段**

users-admin.int.spec.ts 中、`describe('POST /admin/users', ...)` 之后追加：

```typescript
  describe('PATCH /admin/users/:id', () => {
    let aliceId: number;
    beforeAll(async () => {
      aliceId = (await ds.query(`SELECT id FROM users WHERE username='it-uadm-alice'`))[0].id;
    });

    it('重置密码：旧密码 401、新密码 200', async () => {
      const r = await patch(`/admin/users/${aliceId}`, { password: 'alice-pw-456' }, adminCookie);
      expect(r.status).toBe(200);
      expect((await login('it-uadm-alice', 'alice-pw-123')).status).toBe(401);
      expect((await login('it-uadm-alice', 'alice-pw-456')).status).toBe(200);
    });

    it('改邮箱 → 与用户自助入口同一条记录（GET /me/notify-prefs 本人视角一致）', async () => {
      const r = await patch(`/admin/users/${aliceId}`, { email: 'alice-new@example.com' }, adminCookie);
      expect(r.status).toBe(200);
      expect(r.body.email).toBe('alice-new@example.com');
      const aliceCookie = (await login('it-uadm-alice', 'alice-pw-456')).cookie;
      const prefs = await get('/me/notify-prefs', aliceCookie);
      expect(prefs.status).toBe(200);
      const email = (prefs.body as Array<{ kind: string; address: string }>).find((p) => p.kind === 'email');
      expect(email?.address).toBe('alice-new@example.com');   // 后写覆盖：管理员设置对用户自填是覆盖关系
    });

    it('停用三连 + 启用恢复：登录 401（文案含停用）/ 既有会话 401 / 数据行仍在', async () => {
      const aliceCookie = (await login('it-uadm-alice', 'alice-pw-456')).cookie;   // 停用前先拿会话
      const r = await patch(`/admin/users/${aliceId}`, { disabled: true }, adminCookie);
      expect(r.status).toBe(200);
      expect(r.body.disabled).toBe(true);
      // ① 新登录被拒，文案明示停用
      const loginR = await login('it-uadm-alice', 'alice-pw-456');
      expect(loginR.status).toBe(401);
      expect(JSON.stringify(loginR.body)).toContain('停用');
      // ② 既有会话立即失效（SessionsGuard 查库，design §3）
      expect((await get('/subscriptions', aliceCookie)).status).toBe(401);
      // ③ 停用不删数据：用户行（disabled=true）与邮箱偏好原样
      const row = (await ds.query(
        `SELECT u.disabled, p.address FROM users u
           LEFT JOIN user_notify_prefs p ON p.user_id=u.id AND p.kind='email' WHERE u.id=$1`, [aliceId]))[0];
      expect(row.disabled).toBe(true);
      expect(row.address).toBe('alice-new@example.com');
      // 启用恢复
      const enableR = await patch(`/admin/users/${aliceId}`, { disabled: false }, adminCookie);
      expect(enableR.status).toBe(200);
      expect((await login('it-uadm-alice', 'alice-pw-456')).status).toBe(200);
    });

    it('停用自身 → 400「不能停用当前登录账号」（防自锁）', async () => {
      const me = await get('/auth/me', adminCookie);
      const adminId = (me.body as { id: number }).id;
      const r = await patch(`/admin/users/${adminId}`, { disabled: true }, adminCookie);
      expect(r.status).toBe(400);
      expect(JSON.stringify(r.body)).toContain('不能停用当前登录账号');
      // 允许停用其他 admin（双管理员交接场景）：bob 是 Task 6 建的 admin
      const bobId = (await ds.query(`SELECT id FROM users WHERE username='it-uadm-bob'`))[0].id;
      expect((await patch(`/admin/users/${bobId}`, { disabled: true }, adminCookie)).status).toBe(200);
      expect((await patch(`/admin/users/${bobId}`, { disabled: false }, adminCookie)).status).toBe(200);
    });

    it('空 body → 400「无可更新字段」；目标不存在 → 404', async () => {
      expect((await patch(`/admin/users/${aliceId}`, {}, adminCookie)).status).toBe(400);
      expect((await patch('/admin/users/99999999', { disabled: true }, adminCookie)).status).toBe(404);
    });

    it('不提供 username/role 修改：body 带上也被忽略（email 是合法字段，生效）', async () => {
      const r = await patch(`/admin/users/${aliceId}`, { username: 'it-uadm-renamed', role: 'admin', email: 'ignored@example.com' }, adminCookie);
      expect(r.status).toBe(200);
      expect(r.body.username).toBe('it-uadm-alice');   // username 是评审通知 exact-match 键，不改
      expect(r.body.role).toBe('user');                // 改角色高危且无需求
      expect(r.body.email).toBe('ignored@example.com');
    });

    it('非法字段值 → 400（短密码 / 坏邮箱 / disabled 非布尔）', async () => {
      expect((await patch(`/admin/users/${aliceId}`, { password: '1234567' }, adminCookie)).status).toBe(400);
      expect((await patch(`/admin/users/${aliceId}`, { email: 'bad@example' }, adminCookie)).status).toBe(400);
      expect((await patch(`/admin/users/${aliceId}`, { disabled: 'yes' }, adminCookie)).status).toBe(400);
    });
  });
```

- [x] **Step 2：跑集测确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/users-admin.int.spec.ts --no-file-parallelism`
Expected: FAIL——PATCH 路由 404。

- [x] **Step 3：实现 service.update**

`apps/api/src/users/users.service.ts`：import 区追加 `NotFoundException`（合并进 `@nestjs/common` 那行）与 SessionUser：

```typescript
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { SessionUser } from '../auth/sessions.guard';
```

`UsersService` 类内（`create` 之后）新增：

```typescript
  /**
   * PATCH /admin/users/:id：部分更新（与 PATCH /admin/projects/:id 同风格，design §4.2）。
   * 只动提供的字段；每个实际发生的变更各写一条审计（action/reset-password|set-email|disable|enable）。
   * - password：bcrypt 重哈希。已知限制：不踢既有会话（session 无版本号；即时失效由停用承担）。
   * - email：与用户自助入口 PUT /me/notify-prefs/:kind **同一 UPSERT 语义**（同一 SQL 形状，
   *   subscriptions.service.putPref；注释互指）。「后写覆盖」：管理员设置覆盖用户自填，反之亦然。
   * - disabled：true 且目标 = 当前登录 admin → 400（防自锁）；允许停用其他 admin。
   * - username/role **不提供修改**：username 是 commits.author → users.username 评审通知的
   *   exact-match 键，改名破坏历史映射；改角色高危无需求。body 带上即忽略。
   */
  async update(id: number, body: unknown, actor: SessionUser): Promise<UserAdminItem> {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('请求体必须是对象');
    const raw = body as Record<string, unknown>;

    const password = 'password' in raw ? assertPassword(raw.password) : null;
    const email = 'email' in raw ? assertEmail(raw.email) : null;
    const hasDisabled = 'disabled' in raw;
    if (hasDisabled && typeof raw.disabled !== 'boolean') throw new BadRequestException('disabled 必须是布尔值');
    if (password === null && email === null && !hasDisabled) throw new BadRequestException('无可更新字段');

    const targets = (await this.ds.query(`SELECT id, username FROM users WHERE id=$1`, [id])) as Array<{ id: number; username: string }>;
    const target = targets[0];
    if (!target) throw new NotFoundException('用户不存在');
    if (hasDisabled && raw.disabled === true && target.id === actor.id) {
      throw new BadRequestException('不能停用当前登录账号');
    }

    await this.ds.transaction(async (mgr) => {
      if (password !== null) {
        const hash = await bcrypt.hash(password, 12);
        await mgr.query(`UPDATE users SET password_hash=$2 WHERE id=$1`, [id, hash]);
        await writeAudit(mgr, null, 'user-admin', 'ok', { action: 'reset-password', targetUserId: id, username: target.username });
      }
      if (email !== null) {
        await mgr.query(
          `INSERT INTO user_notify_prefs (user_id, kind, address) VALUES ($1,'email',$2)
           ON CONFLICT (user_id, kind) DO UPDATE SET address = EXCLUDED.address, updated_at = now()`,
          [id, email],
        );
        await writeAudit(mgr, null, 'user-admin', 'ok', { action: 'set-email', targetUserId: id, username: target.username });
      }
      if (hasDisabled) {
        await mgr.query(`UPDATE users SET disabled=$2 WHERE id=$1`, [id, Boolean(raw.disabled)]);
        await writeAudit(mgr, null, 'user-admin', 'ok', { action: raw.disabled ? 'disable' : 'enable', targetUserId: id, username: target.username });
      }
    });
    return this.one(id);
  }

  /** 单行取回（与 list 同一 JOIN 形状），作 PATCH 响应 */
  private async one(id: number): Promise<UserAdminItem> {
    const rows = (await this.ds.query(
      `SELECT u.id, u.username, u.role, u.disabled, p.address AS email
         FROM users u
         LEFT JOIN user_notify_prefs p ON p.user_id = u.id AND p.kind = 'email'
        WHERE u.id = $1`,
      [id],
    )) as UserAdminItem[];
    return rows[0];
  }
```

- [x] **Step 4：controller 加 @Patch**

`apps/api/src/users/users.controller.ts`：import 区改为

```typescript
import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { UsersService, type UserAdminItem } from './users.service';
```

类内 `create` 之后追加（actor 取自 SessionsGuard 写入的 `req.user`，不读 body）：

```typescript
  /** PATCH /admin/users/:id：password/email/disabled 部分更新（design §4.2；停用自身在 service 拦 400） */
  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: unknown, @Req() req: Request): Promise<UserAdminItem> {
    return this.users.update(id, dto, req.user as SessionUser);
  }
```

- [x] **Step 5：跑集测确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/users-admin.int.spec.ts --no-file-parallelism`
Expected: PASS（POST + PATCH 两段全绿）。

- [x] **Step 6：Commit**

```bash
git add apps/api/src/users/users.service.ts apps/api/src/users/users.controller.ts apps/api/test/users-admin.int.spec.ts
git commit -m "feat(api): PATCH /admin/users/:id 重置密码/改邮箱/停用启用（部分更新 + 逐动作审计）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 8：GET /admin/users 扩展回显 email/disabled（tasks 2.3）

**Files:**
- Modify: `apps/api/src/users/users.service.ts`（list() 换 JOIN SQL；`UserBrief` 并入 `UserAdminItem`）
- Modify: `apps/api/src/users/users.controller.ts`（list 返回类型）
- Modify: `apps/api/test/review-routes.int.spec.ts:324-338`（字段白名单断言扩展）
- Test: `apps/api/test/users-admin.int.spec.ts`（追加列表回显段）

**Interfaces:**
- Produces: `GET /admin/users?q=` 返回 `UserAdminItem[]`（含 `email: string | null`、`disabled: boolean`）；显式列 SELECT 纪律不变，既有消费方（选评审人控件）只增字段零破坏。

- [x] **Step 1：先改既有断言 + 写新失败用例**

`apps/api/test/review-routes.int.spec.ts` 中「字段仅 id/username/role」用例改为（只放宽白名单，安全断言保留）：

```typescript
    it('q 命中 → 返回匹配用户，字段为 id/username/role/email/disabled（无 password_hash）', async () => {
      const r = await get('/admin/users?q=it-t13x-a', cookieAdmin);

      expect(r.status).toBe(200);
      const names = (r.body as Array<{ username: string }>).map((u) => u.username).sort();
      expect(names).toContain('it-t13x-admin');
      expect(names).toContain('it-t13x-author');
      expect(names).not.toContain('it-t13x-plain');
      // 安全面：响应字段白名单（admin-user-management 扩展 email/disabled 后的完整清单）
      for (const u of r.body as Array<Record<string, unknown>>) {
        expect(Object.keys(u).sort()).toEqual(['disabled', 'email', 'id', 'role', 'username']);
      }
      expect(JSON.stringify(r.body)).not.toContain('password_hash');
      expect(JSON.stringify(r.body)).not.toContain('$2'); // bcrypt hash 的前缀
    });
```

users-admin.int.spec.ts 末尾（PATCH 段之后）追加：

```typescript
  describe('GET /admin/users（扩展回显）', () => {
    it('列表带回 email 与 disabled，且与 PATCH 后状态一致', async () => {
      const r = await get('/admin/users?q=it-uadm-alice', adminCookie);
      expect(r.status).toBe(200);
      const alice = (r.body as Array<{ username: string; email: string | null; disabled: boolean }>).find((u) => u.username === 'it-uadm-alice');
      expect(alice?.email).toBe('ignored@example.com');   // Task 7 最后一次 set-email 的值
      expect(alice?.disabled).toBe(false);
    });

    it('未配置邮箱的用户 email=null（LEFT JOIN 不吞行）', async () => {
      const r = await get('/admin/users?q=it-uadm-user', adminCookie);
      const u = (r.body as Array<{ username: string; email: string | null }>).find((x) => x.username === 'it-uadm-user');
      expect(u).toBeDefined();
      expect(u?.email).toBeNull();
    });

    it('user 角色 → 403；未登录 → 401', async () => {
      expect((await get('/admin/users?q=it-uadm', userCookie)).status).toBe(403);
      expect((await get('/admin/users?q=it-uadm')).status).toBe(401);
    });
  });
```

- [x] **Step 2：跑集测确认失败**

Run: `KB_IT=1 pnpm vitest run apps/api/test/review-routes.int.spec.ts apps/api/test/users-admin.int.spec.ts --no-file-parallelism`
Expected: FAIL——review-routes 的字段白名单（当前实际回 `['id','role','username']`）；users-admin 新段拿不到 email/disabled 字段。

- [x] **Step 3：实现 list 扩展**

`apps/api/src/users/users.service.ts`：删除 `UserBrief` 接口（其唯一消费方 controller 已在 Task 6/7 改为 `UserAdminItem`），`list` 方法替换为：

```typescript
  /**
   * 按用户名模糊检索（大小写不敏感）；`q` 为空 → 返回前 LIMIT 个用户。
   * admin-user-management 起 LEFT JOIN 回显 email（user_notify_prefs kind='email'）与 disabled——
   * 只增字段，既有消费方（选评审人控件）零破坏；显式列 SELECT 纪律不变，永不 SELECT *。
   */
  async list(q?: string): Promise<UserAdminItem[]> {
    const keyword = typeof q === 'string' ? q.trim() : '';
    return (await this.ds.query(
      `SELECT u.id, u.username, u.role, u.disabled, p.address AS email
         FROM users u
         LEFT JOIN user_notify_prefs p ON p.user_id = u.id AND p.kind = 'email'
        WHERE ($1 = '' OR u.username ILIKE '%' || $1 || '%')
        ORDER BY u.id
        LIMIT ${LIMIT}`,
      [keyword],
    )) as UserAdminItem[];
  }
```

`apps/api/src/users/users.controller.ts` 的 `list` 补上显式返回类型：

```typescript
  @Get()
  list(@Query('q') q?: string): Promise<UserAdminItem[]> {
    return this.users.list(q);
  }
```

- [x] **Step 4：跑集测确认通过**

Run: `KB_IT=1 pnpm vitest run apps/api/test/review-routes.int.spec.ts apps/api/test/users-admin.int.spec.ts --no-file-parallelism`
Expected: PASS（review-routes 回归 + users-admin 全段）。

- [x] **Step 5：Commit**

```bash
git add apps/api/src/users/users.service.ts apps/api/src/users/users.controller.ts apps/api/test/review-routes.int.spec.ts apps/api/test/users-admin.int.spec.ts
git commit -m "feat(api): GET /admin/users 扩展回显 email 与 disabled（LEFT JOIN，显式列纪律不变）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 9：审计断言补全 + 错误面收口（tasks 2.5）

**Files:**
- Test: `apps/api/test/users-admin.int.spec.ts`（追加审计段；全文件 + auth-matrix 终跑）

**Interfaces:**
- Consumes: Task 6/7 产生的 `sync_events` 审计行（`kind='user-admin'`、`project_id IS NULL`）。

- [x] **Step 1：追加审计断言段**

users-admin.int.spec.ts 末尾追加：

```typescript
  describe('审计（kind=user-admin，design §8）', () => {
    it('create/reset-password/set-email/disable/enable 各有一行；project_id IS NULL；detail 无密码与邮箱明文', async () => {
      const rows = (await ds.query(
        `SELECT detail, project_id FROM sync_events WHERE kind='user-admin' AND detail->>'username'='it-uadm-alice' ORDER BY id`,
      )) as Array<{ detail: Record<string, unknown>; project_id: number | null }>;
      const actions = rows.map((r) => (r.detail as { action: string }).action);
      for (const a of ['create', 'reset-password', 'set-email', 'disable', 'enable']) {
        expect(actions).toContain(a);
      }
      for (const r of rows) {
        expect(r.project_id).toBeNull();   // 平台级事件不属于任何项目
        // detail 白名单 {action, targetUserId, username}（create 另有 role）：绝不含密码、不含邮箱明文
        const s = JSON.stringify(r.detail);
        expect(s).not.toContain('"password"');   // 带引号 token：检「无 password 键」，不误伤 action 枚举值 reset-password
        expect(s).not.toContain('alice-pw-123');
        expect(s).not.toContain('alice-pw-456');
        expect(s).not.toContain('@example.com');
      }
    });

    it('管理员写操作对非 admin 一律 403、未登录一律 401（POST/PATCH/GET 全覆盖）', async () => {
      const body = { username: 'it-uadm-nope3', password: 'long-enough-pw', email: 'n3@example.com' };
      expect((await post('/admin/users', body, userCookie)).status).toBe(403);
      expect((await post('/admin/users', body)).status).toBe(401);
      const aliceId = (await ds.query(`SELECT id FROM users WHERE username='it-uadm-alice'`))[0].id;
      expect((await patch(`/admin/users/${aliceId}`, { disabled: true }, userCookie)).status).toBe(403);
      expect((await req().patch(`/admin/users/${aliceId}`).send({ disabled: true })).status).toBe(401);
    });
  });
```

- [x] **Step 2：跑通全文件 + auth-matrix 回归**

Run: `KB_IT=1 pnpm vitest run apps/api/test/users-admin.int.spec.ts apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism`
Expected: PASS（auth-matrix 既有角色矩阵在 RolesGuard 复用 req.user 后全绿——design §8 的回归要求）。

- [x] **Step 3：Commit**

```bash
git add apps/api/test/users-admin.int.spec.ts
git commit -m "test(api): user-admin 审计断言（NULL 行/白名单/无密码）与 403/401 错误面收口

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 10：web api.ts 用户管理调用（tasks 3.1）

**Files:**
- Modify: `apps/web/src/api.ts`（追加用户管理段）

**Interfaces:**
- Consumes: Task 8 的 `GET /admin/users` 形状、Task 6/7 的 POST/PATCH 契约。
- Produces（Task 11 的 UserManageView 消费）：
  - `interface UserAdminItem { id: number; username: string; role: 'admin' | 'user'; email: string | null; disabled: boolean }`
  - `searchUsers(q?: string): Promise<UserAdminItem[]>`（列表/搜索复用同一端点）
  - `createUser(body: { username: string; password: string; email: string; role?: 'admin' | 'user' }): Promise<UserAdminItem>`
  - `updateUser(id: number, body: { password?: string; email?: string; disabled?: boolean }): Promise<UserAdminItem>`

- [x] **Step 1：api.ts 追加用户管理段**

在 `apps/web/src/api.ts` 文件末尾（通知中心段之后）追加：

```typescript
// ---------------------------------------------------------------------------
// 用户管理（admin-user-management）
// ---------------------------------------------------------------------------

/** 管理端用户列表项：GET /admin/users 返回形状（服务端 UserAdminItem 的 web 镜像，字段同源） */
export interface UserAdminItem {
  id: number; username: string; role: 'admin' | 'user';
  /** 投递邮箱（user_notify_prefs kind='email'）；未配置 → null */
  email: string | null;
  /** 停用位：true = 登录与既有会话都被 401 */
  disabled: boolean;
}

/** 用户检索（渐进搜索）：q 为空 → 前 50 个 */
export function searchUsers(q: string): Promise<UserAdminItem[]> {
  return api.get<UserAdminItem[]>('/admin/users', { params: q ? { q } : {} }).then((r) => r.data);
}

/** 创建账号：校验在服务端（400 中文错误直出），前端仅做即时反馈 */
export function createUser(body: { username: string; password: string; email: string; role?: 'admin' | 'user' }): Promise<UserAdminItem> {
  return api.post<UserAdminItem>('/admin/users', body).then((r) => r.data);
}

/** 部分更新：只送要改的字段（password/email/disabled）；username/role 服务端不接受 */
export function updateUser(id: number, body: { password?: string; email?: string; disabled?: boolean }): Promise<UserAdminItem> {
  return api.patch<UserAdminItem>(`/admin/users/${id}`, body).then((r) => r.data);
}
```

- [x] **Step 2：类型检查通过**

Run: `pnpm --filter @kb/web exec vue-tsc --noEmit`
Expected: 0 错误（纯新增，无既有引用变化）。

- [x] **Step 3：Commit**

```bash
git add apps/web/src/api.ts
git commit -m "feat(web): api.ts 用户管理调用（searchUsers/createUser/updateUser + UserAdminItem）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 11：用户管理页 + 路由 + 导航（tasks 3.2 + 3.3）

**Files:**
- Create: `apps/web/src/views/UserManageView.vue`
- Modify: `apps/web/src/routes.ts`（`/users` 路由）
- Modify: `apps/web/src/App.vue:15`（导航入口）
- Test: `pnpm test:unit` 回归（routes.spec 等）

**Interfaces:**
- Consumes: Task 10 的三个 api 函数与 `UserAdminItem`；@kb/shared 的 `isValidEmail/isValidPassword/isValidUsername`（Task 5）；Element Plus（ElMessageBox.confirm 先例：SettingsView/QaView）。

- [x] **Step 1：routes.ts 加路由**

`/products` 一行之后追加：

```typescript
  { path: '/users', component: () => import('./views/UserManageView.vue'), meta: { admin: true } },
```

（`meta.admin` 与 `/products` 同款：router.beforeEach 里非 admin 直接回 `/`。）

- [x] **Step 2：App.vue 加导航**

「产品管理」链接行之后追加（同一 `v-if="isAdmin"` 门控，design §6）：

```vue
      <router-link v-if="isAdmin" to="/users">用户管理</router-link>
```

- [x] **Step 3：写 UserManageView.vue**

Create `apps/web/src/views/UserManageView.vue`：

```vue
<template>
  <div>
    <div class="head">
      <h3 style="margin: 0">用户管理</h3>
      <el-input v-model="q" placeholder="按用户名搜索" clearable style="width: 220px" @input="debouncedLoad" />
      <span style="flex: 1" />
      <el-button type="primary" @click="openCreate">添加用户</el-button>
    </div>

    <el-table v-loading="loading" :data="rows" size="small" style="margin-top: 12px">
      <el-table-column prop="username" label="用户名" min-width="140" />
      <el-table-column label="角色" width="90">
        <template #default="{ row }">
          <el-tag :type="row.role === 'admin' ? 'danger' : 'info'" size="small">{{ row.role === 'admin' ? '管理员' : '用户' }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="email" label="邮箱（通知投递）" min-width="200" />
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag v-if="row.disabled" type="warning" size="small">已停用</el-tag>
          <el-tag v-else type="success" size="small">正常</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="240">
        <template #default="{ row }">
          <el-button size="small" @click="openReset(row)">重置密码</el-button>
          <el-button size="small" @click="openEmail(row)">改邮箱</el-button>
          <el-button v-if="!row.disabled" size="small" text type="warning" @click="toggle(row, true)">停用</el-button>
          <el-button v-else size="small" text type="success" @click="toggle(row, false)">启用</el-button>
        </template>
      </el-table-column>
    </el-table>

    <!-- 添加用户：前端校验与服务端同源（@kb/shared user-rules），服务端仍是唯一闸口 -->
    <el-dialog v-model="createVisible" title="添加用户" width="480px">
      <el-form label-width="90px">
        <el-form-item label="用户名">
          <el-input v-model="form.username" placeholder="3–64 位，字母或数字开头" />
        </el-form-item>
        <el-form-item label="初始密码">
          <el-input v-model="form.password" type="password" show-password placeholder="8–72 位" />
        </el-form-item>
        <el-form-item label="邮箱">
          <el-input v-model="form.email" placeholder="name@example.com" />
        </el-form-item>
        <el-form-item label="角色">
          <el-select v-model="form.role" style="width: 160px">
            <el-option label="用户" value="user" />
            <el-option label="管理员" value="admin" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitCreate">创建</el-button>
      </template>
    </el-dialog>

    <!-- 重置密码：不踢既有会话（已知限制，见管理指南） -->
    <el-dialog v-model="resetVisible" :title="`重置密码：${active?.username ?? ''}`" width="420px">
      <el-input v-model="newPassword" type="password" show-password placeholder="新密码（8–72 位）" />
      <template #footer>
        <el-button @click="resetVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitReset">确认重置</el-button>
      </template>
    </el-dialog>

    <!-- 改邮箱：与用户自填互为覆盖（后写胜出），对话框内明示该语义 -->
    <el-dialog v-model="emailVisible" :title="`修改邮箱：${active?.username ?? ''}`" width="440px">
      <el-alert type="info" :closable="false" show-icon style="margin-bottom: 10px"
        title="将写入该用户的邮箱投递地址；若用户随后在「个人设置」自填，会覆盖这里的值（后写胜出）。" />
      <el-input v-model="newEmail" placeholder="name@example.com" />
      <template #footer>
        <el-button @click="emailVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitEmail">确认修改</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { isValidEmail, isValidPassword, isValidUsername } from '@kb/shared';
import { createUser, searchUsers, updateUser, type UserAdminItem } from '../api';

/** 用户管理页（design §6，范式参照 ProductManageView）：列表 + 搜索 + 添加 + 行内三操作。 */
const rows = ref<UserAdminItem[]>([]);
const loading = ref(false);
const saving = ref(false);
const q = ref('');

const createVisible = ref(false);
const resetVisible = ref(false);
const emailVisible = ref(false);
const active = ref<UserAdminItem | null>(null);
const newPassword = ref('');
const newEmail = ref('');
const form = ref({ username: '', password: '', email: '', role: 'user' as 'admin' | 'user' });

async function load(): Promise<void> {
  loading.value = true;
  try {
    rows.value = await searchUsers(q.value.trim());
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '加载用户列表失败');
  } finally {
    loading.value = false;
  }
}

/** 搜索防抖 300ms（即时过滤，不打爆接口） */
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedLoad(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => void load(), 300);
}
onBeforeUnmount(() => { if (debounceTimer) clearTimeout(debounceTimer); });

function openCreate(): void {
  form.value = { username: '', password: '', email: '', role: 'user' };
  createVisible.value = true;
}

async function submitCreate(): Promise<void> {
  const f = form.value;
  if (!isValidUsername(f.username)) { ElMessage.warning('用户名须 3–64 位、字母或数字开头（可含 . _ -）'); return; }
  if (!isValidPassword(f.password)) { ElMessage.warning('密码须 8–72 位'); return; }
  if (!isValidEmail(f.email)) { ElMessage.warning('邮箱格式不正确'); return; }
  saving.value = true;
  try {
    await createUser(f);
    ElMessage.success(`已创建 ${f.username}`);
    createVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '创建失败');
  } finally {
    saving.value = false;
  }
}

function openReset(row: UserAdminItem): void {
  active.value = row; newPassword.value = ''; resetVisible.value = true;
}

async function submitReset(): Promise<void> {
  if (!active.value) return;
  if (!isValidPassword(newPassword.value)) { ElMessage.warning('密码须 8–72 位'); return; }
  saving.value = true;
  try {
    await updateUser(active.value.id, { password: newPassword.value });
    ElMessage.success(`已重置 ${active.value.username} 的密码`);
    resetVisible.value = false;
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '重置失败');
  } finally {
    saving.value = false;
  }
}

function openEmail(row: UserAdminItem): void {
  active.value = row; newEmail.value = row.email ?? ''; emailVisible.value = true;
}

async function submitEmail(): Promise<void> {
  if (!active.value) return;
  if (!isValidEmail(newEmail.value)) { ElMessage.warning('邮箱格式不正确'); return; }
  saving.value = true;
  try {
    await updateUser(active.value.id, { email: newEmail.value });
    ElMessage.success(`已更新 ${active.value.username} 的邮箱`);
    emailVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '修改失败');
  } finally {
    saving.value = false;
  }
}

/** 停用需二次确认（启用幂等、无需确认）；停用后该用户登录与既有会话立即 401 */
async function toggle(row: UserAdminItem, disabled: boolean): Promise<void> {
  if (disabled) {
    try {
      await ElMessageBox.confirm(
        `停用后「${row.username}」将立即无法登录，既有会话也随之失效（数据与订阅保留）。确认停用？`,
        '停用账号',
        { type: 'warning', confirmButtonText: '停用', cancelButtonText: '取消' },
      );
    } catch {
      return;   // 用户取消
    }
  }
  try {
    await updateUser(row.id, { disabled });
    ElMessage.success(disabled ? `已停用 ${row.username}` : `已启用 ${row.username}`);
    await load();
  } catch (e) {
    ElMessage.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || '操作失败');
  }
}

onMounted(load);
</script>

<style scoped>
.head { display: flex; gap: 10px; align-items: center; }
</style>
```

- [x] **Step 4：单测回归 + 构建**

Run: `pnpm test:unit && pnpm --filter @kb/web build`
Expected: PASS（routes.spec 等既有用例不回归）；vue-tsc + vite build 0 错误。

- [x] **Step 5：Commit**

```bash
git add apps/web/src/views/UserManageView.vue apps/web/src/routes.ts apps/web/src/App.vue
git commit -m "feat(web): /users 用户管理页（列表/搜索/添加/重置密码/改邮箱/停用启用）+ admin 导航

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 12：手工 E2E——用新功能创建 3 个账号（tasks 4.1）

**Files:** 无代码改动（纯验证）。

- [x] **Step 1：起 dev 栈**

Run: `pnpm dev:pg && pnpm migrate`，然后两个终端分别 `pnpm dev:api` 与 `pnpm dev:web`
Expected: api 就绪（健康检查 `/health` pg=up）、web 在 :5173 可开。

- [x] **Step 2：创建 3 个账号**

以 admin 登录 web（:5173）→ 导航「用户管理」（仅 admin 可见）→「添加用户」依次创建：
- `wushichuan` / 初始密码 `12345678`
- `wangwenrong` / 初始密码 `12345678`
- `wangzhiqiang` / 初始密码 `12345678`

邮箱地址以用户当时提供的为准（**执行时若用户未提供，先询问，不要编造**）。角色默认 user。

- [x] **Step 3：逐账号登录验证**

退出 admin → 分别用三个新账号登录（`12345678`）→ 均成功进入项目列表；导航上**不出现**「产品管理/用户管理」入口（user 角色）。

- [x] **Step 4：列表回显核对**

重新以 admin 登录 → 「用户管理」页能看到 3 个新账号，邮箱/状态（正常）显示正确；搜索框输入 `wang` 即时过滤出 wangwenrong 与 wangzhiqiang。

- [x] **Step 5：验证结论记录**

在会话中记录验证结果（3 账号名、登录结果、列表回显结果）。无需 commit。

---

### Task 13：全量回归（tasks 4.2）

**Files:** 无新增（如回归暴露问题，修复随所属文件提交）。

- [x] **Step 1：单测全量**

Run: `pnpm test:unit`
Expected: 全绿（含 kb-core audit、shared user-rules、web 既有 specs）。

- [x] **Step 2：集成测试全量**

前置：`pnpm dev:pg`（PG 含 kb_test 库）。
Run: `KB_IT=1 pnpm test:int`
Expected: 全绿（重点：users-admin、auth-matrix、review-routes、subscriptions、tokens）。

- [x] **Step 3：冒烟**

前置：全栈已起（`docker compose --env-file .env -f ops/docker-compose.yml --profile full up -d --build`，或 dev 栈等价物 + worker 已连队列）。
Run: `API_URL=http://127.0.0.1:<KB_API_PORT> pnpm smoke`（端口取 .env 的 `KB_API_PORT`）
Expected: `[smoke] PASS`（本 change 不新增端点到冒烟面，回归性质）。

- [x] **Step 4：如有修复则提交**

```bash
git add <修复文件>
git commit -m "fix: 回归修复（具体说明）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

### Task 14：文档——账号管理使用说明（tasks 4.3）

**Files:**
- Create: `docs/kb-platform/user-admin-guide.md`

- [x] **Step 1：写使用说明（zh-CN，面向管理员）**

文档必含小节（对齐设计文档 §4/§9 与 docs/kb-platform 既有指南风格）：

1. **入口与权限**：`/users`「用户管理」，仅 admin 可见（非 admin 访问回首页）；401/403 语义（未登录/停用会话 → 401 自动跳登录）。
2. **创建账号**：字段规则（用户名 3–64 位 `^[A-Za-z0-9][A-Za-z0-9._-]*$`、密码 8–72 位——72 上限的原因：bcrypt 只取前 72 字节，超长拒绝而非截断、邮箱形状 ≤256、角色默认 user）；重名 409。
3. **重置密码**：旧密码立即失效；**已知限制：不踢既有会话**（session 无版本号；需要即时失效请走「停用」）。
4. **改邮箱与「后写覆盖」语义**：管理员改邮箱与用户在「个人设置」自填是同一条 `user_notify_prefs` 记录，后写覆盖先写——文中给出两个方向的操作示例。
5. **停用/启用**：停用立即生效（登录 401「账号已停用」+ 既有会话 401）；数据、订阅、评审归属全部保留；启用即恢复；不能停用当前登录账号（防自锁）；允许停用其他 admin。
6. **审计**：所有写操作落 `sync_events`（kind=`user-admin`，平台级、不属于任何项目时间线）；detail 只含 action/targetUserId/username(/role)，不含密码与邮箱明文。

- [x] **Step 2：Commit**

```bash
git add docs/kb-platform/user-admin-guide.md
git commit -m "docs(kb-platform): 管理员账号管理使用说明（含邮箱后写覆盖语义）

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

---

## Self-Review 结论（计划完成后自查）

1. **Spec 覆盖**：设计文档 §2（migration）→ Task 1；§3（鉴权路径）→ Task 2/3；§4.1（POST）→ Task 6；§4.2（PATCH）→ Task 7；§4.3（GET 扩展）→ Task 8；§5（kb-core 审计）→ Task 4；§6（web）→ Task 10/11；§7（错误处理汇总）→ Task 6/7/8/9 各错误面用例；§8（测试策略）→ Task 3/5/9 + 各 Task 内 TDD 步骤 + Task 12/13；§9 已知限制 → Task 14 文档记档。tasks.md 14 项全部映射（见总览表）。
2. **无占位符**：所有代码步骤给出完整可落地代码；手工步骤给出确切命令与预期。
3. **类型一致性**：`UserAdminItem` 五字段在 api（Task 6 定义、Task 8 list 复用）与 web（Task 10 镜像）一致；`SessionUser`（Task 2 定义）在 Task 7 controller/service 复用；`writeAudit(ds: DataSource | EntityManager, projectId: number | null, kind: AuditKind, ...)`（Task 4）与 Task 6/7 的事务内调用一致；`isValid*`（Task 5）在 Task 6 校验包装与 Task 11 前端同源。
