---
change: project-admin-delegation
design-doc: docs/superpowers/specs/2026-09-24-project-admin-delegation-design.md
base-ref: 1667fedd68d124c8321f887c59b7ba84fe4e7b84
archived-with: 2026-09-24-project-admin-delegation
---

# project-admin-delegation 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 把项目管理面按项目委托给名单内用户（项目管理员 = admin ∨ 该项目名单命中）：开放 sync/reindex/events、PATCH 9 个配置字段、名单管理与受限选人；基础设施字段与 import 保持 admin-only。

**架构：** 方案 A 零新守卫——复用 `ProjectAccessGuard`，开放路由挂方法级 `@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)`（RolesGuard 的 `getAllAndOverride` 保证方法级元数据覆盖类级）；PATCH 字段分级在 `ProjectsService.update` 顶部以 `INFRA_FIELDS` 常量做原子 403 拒绝；审计 detail 补 actor；web 门控换 `canManage` 判定。

**技术栈：** NestJS 10（api）、Vue 3 + element-plus（web）、vitest 2.1.8（root 单测 + KB_IT=1 集成）、supertest。

**Spec（事实源，随计划一起读）：**
- 技术设计：`docs/superpowers/specs/2026-09-24-project-admin-delegation-design.md`（下称 Design Doc，按 § 引用）
- 任务边界：`openspec/changes/project-admin-delegation/tasks.md`（10 任务，本计划逐任务展开）
- 验收场景：`openspec/changes/project-admin-delegation/specs/kb-admin-management/spec.md`、`specs/kb-project-access/spec.md`

## Global Constraints（每个任务都隐含遵守）

1. **产物与错误文案全中文（zh-CN）**；代码注释延续仓内密度（讲 why 不讲 what）。
2. **本仓 .vue 不做渲染单测**：`vue-tsc`（`pnpm --filter @kb/web build`）是模板类型唯一防线；接线纪律由 source-text wiring spec（`apps/web/src/views/project-entry-wiring.spec.ts`）把守。
3. **审计纪律**：审计 detail 绝不含密码/邮箱明文/凭据。本 change 后 `project-access` 的 detail 白名单为 `{action, actor: {id, username, role}, added, removed}`——actor 只取 `SessionUser` 三字段，无敏感材料。
4. **products/ 数据区只读**：测试夹具一律落临时目录（`mkdtempSync`）与 `kb_test` 库，绝不写 `products/`；HTTP 走查也不对其做破坏性操作。
5. **向前兼容规则（Design Doc §3）**：未来 PATCH 新增管理字段**默认进 `INFRA_FIELDS`**，显式委托才移出——防止新字段自动向项目管理员开放。
6. **404 同形纪律**：名单外用户对所有新开放路由得到 `{statusCode:404, message:'项目不存在'}`（逐字，禁 `objectContaining`/通配）；PATCH 基础设施字段被拒 = 403 `{statusCode:403, message:'需要管理员权限'}`（与 RolesGuard 同文案）；import 对 user 一律 403（名单内外同码）。
7. **不动面（防计划外扩散）**：`import`/创建 `POST /admin/projects`/管理列表 `GET /admin/projects`/管理详情 `GET :id` 仍类级 `@Roles('admin')`；基础设施字段 `name/svnUrl/credentials/hookToken` admin-only；review-routes 端点（`PUT /admin/projects/:id/review-routes`）不动；多人评审全票通过不在本 change；MCP 三只读工具、SVN 凭据加密/掩码纪律、产品/项目创建与删除、全局用户管理（`/admin/users`）一律不动。
8. **守卫顺序是承载性的**：`app.module.ts` APP_GUARD 顺序 SessionsGuard → RolesGuard 不得改动；`ProjectAccessGuard` 逻辑零改动（本 change 只更新文件头注释）。
9. **SQL 显式列纪律**：永不 `SELECT *`（`users` 表有 `password_hash`）；受限选人只 `SELECT u.id, u.username`。
10. **测试命令**（仓库根执行）：单条单测 `pnpm vitest run <spec 路径>`；全量单测 `pnpm test:unit`；集成需 PG+Redis（`pnpm dev:pg`）后 `KB_IT=1 pnpm vitest run <int spec> --no-file-parallelism`；全量集成 `pnpm test:int`；web 构建 `pnpm --filter @kb/web build`（内含 `vue-tsc --noEmit`）。
11. **执行环境**：Comet change `project-admin-delegation`，Classic 工作流 Build 阶段允许普通写入；git 提交留在 main，按任务小步提交，提交信息末尾加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
12. **关键事实纠偏**：sync 控制器实际路径是 `apps/api/src/sync/sync.controller.ts`（不是 `projects/` 下）；`apps/api/src/users/users.module.ts` **已经** `exports: [UsersService]`——本 change 只需给 `projects.module.ts` 加 `imports: [UsersModule]`，users.module 不需要改。

## 文件结构总览（改动地图）

| 文件 | 动作 | 任务 |
|---|---|---|
| `apps/api/src/projects/access.guard.ts` | 仅更新文件头注释（逻辑零改动） | 1.1 |
| `apps/api/test/auth-matrix.int.spec.ts` | 扩 MatrixController 机制用例 + 新增 delegation 矩阵 describe | 1.1/1.2/2.1/2.2/2.3/2.4 |
| `apps/api/src/sync/sync.controller.ts` | sync/reindex/events 挂方法级双装饰器；import 不动 | 2.1 |
| `apps/api/src/projects/projects.service.ts` | `INFRA_FIELDS` 常量 + `update` 第三参 actor + 顶部原子拒绝闸 | 2.2 |
| `apps/api/src/projects/projects.controller.ts` | PATCH :id 挂双装饰器 + `@Req()` 传 actor | 2.2 |
| `apps/api/src/projects/projects-delegation.spec.ts` | 新建：update 字段分级单测 | 2.2 |
| `apps/api/test/projects-config.int.spec.ts` | 既有「user PATCH → 403」断言改为 404 同形 | 2.2 |
| `apps/api/src/projects/access.controller.ts` | GET/PUT :id/access 挂双装饰器 + 传 actor；新增 GET :id/access/users | 2.3/2.4 |
| `apps/api/src/projects/access.service.ts` | `replace` 第三参 actor + 审计 detail 补 actor | 2.3 |
| `packages/kb-core/src/audit.ts` | 仅更新 `project-access` kind 注释（detail 白名单补 actor） | 2.3 |
| `apps/api/src/projects/access.service.spec.ts` | 扩展：replace 审计 actor 单测（fake ds） | 2.3 |
| `apps/api/test/project-access-admin.int.spec.ts` | 既有「非管理员 403」改 404 同形 + 追加项目管理员场景（整体替换/自移出/级联/审计 actor） | 2.3 |
| `apps/api/src/users/users.service.ts` | 新增 `UserPickerItem` + `listForPicker` | 2.4 |
| `apps/api/src/users/users.picker.spec.ts` | 新建：listForPicker 字段收敛单测 | 2.4 |
| `apps/api/src/projects/projects.module.ts` | `imports` 加 `UsersModule` | 2.4 |
| `apps/web/src/views/ProjectDetailView.vue` | `canManage` 判定四处 + onMounted 顺序 | 3.1 |
| `apps/web/src/views/ProjectListView.vue` | 同步按钮全员渲染、导入保持 isAdmin | 3.2 |
| `apps/web/src/api.ts` | 新增 `AccessUserOption` + `searchAccessUsers` | 3.2 |
| `apps/web/src/views/ProjectDetailView.vue` | 名单卡选人切到受限选人端点（配合 3.2） | 3.2 |
| `apps/web/src/views/project-entry-wiring.spec.ts` | 3.2 改既有导入/同步 pin；4.1 追加 delegation describe | 3.2/4.1 |
| `docs/kb-platform/project-access-guide.md` | 权限口径更新 | 4.3 |

---

### Task 1.1: 守卫判定落地（机制验证 + 守卫头注释）

**Files:**
- Modify: `apps/api/src/projects/access.guard.ts:7-16`（仅文件头注释）
- Test: `apps/api/test/auth-matrix.int.spec.ts`（扩展既有最小矩阵 describe）

**Interfaces:**
- Consumes: `ProjectAccessGuard`（现符号，逻辑零改动）、RolesGuard 的 `getAllAndOverride` 机制（`apps/api/src/auth/roles.guard.ts:16`）。
- Produces: 验证结论「方法级 `@Roles('admin','user')` + `@UseGuards(ProjectAccessGuard)` 组合按预期执行」（后续 2.x 挂真实路由依赖此结论）；auth-matrix 内新增夹具变量 `dlgPid`/`user2Cookie`（1.2/2.x 不复用——delegation describe 自建夹具）。

**背景（执行者需知）：** auth-matrix.int.spec.ts 现有一个最小 `MatrixController` + TestModule（提供 `DATA_SOURCE`、`AuthService`、两个 APP_GUARD），不挂真实业务控制器。本任务在其上复刻 delegation 挂法，先证明机制再动真实路由。

- [x] **Step 1: 写失败测试**——`apps/api/test/auth-matrix.int.spec.ts` 既有 describe 内扩展：

  1a. import 行改两处：
  - 第 5 行 `import { Controller, Get, HttpCode, Module, Post } from '@nestjs/common';` → 追加 `UseGuards`
  - 第 17 行 `import { Roles } from '../src/auth/roles.decorator';` 之后新增：
    ```ts
    import { ProjectAccessGuard } from '../src/projects/access.guard';
    ```

  1b. `MatrixController` 类体末尾（`adminOnly` 方法后）追加：
  ```ts
  /** delegation 挂法样例（project-admin-delegation design §2）：方法级 @Roles('admin','user')
   *  先放过 RolesGuard，路由级 ProjectAccessGuard 再做真正授权（admin 短路 ∨ 名单命中 ∨ 404 同形）。 */
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @Get('delegated/:id')
  delegated(): string { return 'delegated-ok'; }
  ```

  1c. describe 作用域加变量 `let dlgPid: number;`（与 `userCookie` 声明并列），并在 `beforeAll` 的 users INSERT（第 43-45 行）之后追加夹具：
  ```ts
  // delegation 夹具（project-admin-delegation）：一个项目 + 名单只含 it-user（it-user2 名单外）
  await ds.query(`INSERT INTO users (username, password_hash, role, disabled) VALUES ('it-user2', $1, 'user', false)`,
    [await bcrypt.hash('pw-user2', 4)]);
  await ds.query(`INSERT INTO products (slug, name) VALUES ('it-mtx', '守卫矩阵产品') ON CONFLICT DO NOTHING`);
  await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
    SELECT id, 'it-mtx-proj', '守卫矩阵项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-mtx'
    ON CONFLICT DO NOTHING`);
  await ds.query(`INSERT INTO project_user_access (project_id, user_id)
    SELECT p.id, u.id FROM projects p JOIN users u ON u.username='it-user' WHERE p.slug='it-mtx-proj'
    ON CONFLICT DO NOTHING`);
  dlgPid = Number(((await ds.query(
    `SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='it-mtx' AND p.slug='it-mtx-proj'`,
  )) as Array<{ id: number }>)[0].id);
  ```
  在第 69 行 `userCookie = ...` 之后追加登录：
  ```ts
  user2Cookie = (await login('it-user2', 'pw-user2')).headers['set-cookie'][0].split(';')[0];
  ```
  （`let user2Cookie: string;` 一并加到作用域变量区。）

  1d. `afterAll` 在 `await app?.close();` 之前追加清理：
  ```ts
  await ds?.query(`DELETE FROM projects p USING products pr WHERE p.product_id=pr.id AND pr.slug='it-mtx'`).catch(() => undefined);
  await ds?.query(`DELETE FROM products WHERE slug='it-mtx'`).catch(() => undefined);
  ```

  1e. describe 末尾追加用例（放在现有最后一个 `it` 之后）：
  ```ts
  it('delegation 挂法（方法级双装饰器）：未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/matrix/delegated/${dlgPid}`)).status).toBe(401);
  });
  it('delegation 挂法：名单内 user → 200（守卫放行）', async () => {
    const r = await request(app.getHttpServer()).get(`/matrix/delegated/${dlgPid}`).set('Cookie', userCookie);
    expect(r.status).toBe(200);
    expect(r.text).toBe('delegated-ok');
  });
  it('delegation 挂法：名单外 user → 404 与「项目不存在」逐字同形（防枚举）', async () => {
    const r = await request(app.getHttpServer()).get(`/matrix/delegated/${dlgPid}`).set('Cookie', user2Cookie);
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ statusCode: 404, message: '项目不存在' });
  });
  it('delegation 挂法：admin → 200（守卫内 admin 短路，不查名单）', async () => {
    const r = await request(app.getHttpServer()).get(`/matrix/delegated/${dlgPid}`).set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.text).toBe('delegated-ok');
  });
  it('delegation 挂法：非法 id（user）→ 守卫先于管道 404 同形', async () => {
    const r = await request(app.getHttpServer()).get('/matrix/delegated/abc').set('Cookie', user2Cookie);
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ statusCode: 404, message: '项目不存在' });
  });
  ```

- [x] **Step 2: 跑测试确认全绿**（机制在现码上已成立，本任务是钉住它——这些用例应直接通过）

  Run: `pnpm dev:pg`（确保 PG/Redis 起着）→ `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism`
  Expected: PASS（全部用例含新增 5 条）。若有红，红处即机制假设不成立——停下按 Design Doc §2.1 复核，不要改守卫逻辑。

- [x] **Step 3: 更新 `apps/api/src/projects/access.guard.ts` 文件头注释**（第 7-16 行 docblock 整体替换为下文；`@Injectable` 起的代码一字不动）：
  ```ts
  /**
   * 项目访问守卫（design §4.1，方案 A 守卫集中制）：挂在路径参数含项目 id 的用户侧控制器。
   *
   * 挂载形态两种（project-admin-delegation design §2）：
   * - 控制器级：用户侧只读控制器（search/browse/history/reviews/qa 等全类 @UseGuards）；
   * - 方法级：管理面委托路由——类级 @Roles('admin') 兜底之外，方法级 @Roles('admin','user')
   *   先放过 RolesGuard（getAllAndOverride 方法元数据覆盖类级），再由本守卫执行真正授权。
   *   判定语义单一来源（canAccess），不因挂载层级漂移。
   *
   * - 全局 SessionsGuard 先行（APP_GUARD 顺序），req.user 已就位——每请求恰好一次用户查询的总账不破；
   * - admin 直接放行（短路在判定函数内，不查库）；无 :id 参数（列表路由）直通，过滤在 service；
   * - id 非正整数或超 int4 上界 → 404（守卫先于 ParseIntPipe 运行，同形语义不受管道异常形状影响）；
   * - 未授权 → 404 {message:'项目不存在'}——与 ProjectsService.get 抛出的 404 逐字一致，
   *   未授权与不存在同形（防枚举）。
   * 约定：路径参数名恒为 id（既有控制器实证一致；新控制器若改参数名需显式断言，design §9）。
   */
  ```

- [x] **Step 4: 复跑 + 全量单测不受影响**

  Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism && pnpm test:unit`
  Expected: PASS（注释改动不影响任何行为）。

- [x] **Step 5: Commit**

  ```bash
  git add apps/api/src/projects/access.guard.ts apps/api/test/auth-matrix.int.spec.ts
  git commit -m "feat(api): delegation 守卫机制用例（方法级双装饰器×404 同形）+ 守卫头注释补充方法级挂载说明

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** 新增 5 条机制用例全绿；守卫文件 diff 只有注释；`pnpm test:unit` 全绿。

---

### Task 1.2: delegation 全量矩阵夹具 + import 兜底回归

**Files:**
- Test: `apps/api/test/auth-matrix.int.spec.ts`（文件末尾新增第二个 describe）

**Interfaces:**
- Consumes: `AppModule`（真实全模块）、`PgSessionStore`、`syncJobId`/`QUEUE_SVN_SYNC`（afterAll 清队列用）。
- Produces: delegation 矩阵 describe 的夹具与助手——变量 `pid`/`u1Cookie`（名单内=项目管理员）/`u2Cookie`（名单外）/`adminCookie`，助手 `req()`/`login()`/`assertNotFound(r)`。**任务 2.1/2.2/2.3/2.4 的用例全部追加在这个 describe 内**，共享同一夹具。

**背景：** 现有 sync.controller 对 user 一律 403（类级 `@Roles('admin')`）。本任务先建全量矩阵夹具并钉住「import 兜底不受后续挂载影响」——此时写下的用例应直接通过（回归钉），2.x 挂真实路由后再往里追加行为用例。

- [x] **Step 1: 文件末尾追加 delegation describe（夹具 + 2 条回归用例）**

  import 区追加（文件头部）：
  ```ts
  import { Queue } from 'bullmq';
  import { QUEUE_SVN_SYNC, loadPlatformConfig, syncJobId } from '@kb/shared';
  ```
  （`SESSION_TTL_MS`、`createDataSource`、`AppModule`、`DATA_SOURCE`、`PgSessionStore` 已有 import 则复用；注意本文件已 import `loadPlatformConfig`/`session`/`supertest`/`DataSource` 类型——只补缺的。）

  文件末尾追加：
  ```ts
  d('delegation 矩阵（集成）：管理面委托 × admin/名单内/名单外（project-admin-delegation）', () => {
    let app: INestApplication;
    let ds: DataSource;
    let adminCookie: string;
    let u1Cookie: string; // 名单内 = 项目管理员
    let u2Cookie: string; // 名单外
    let pid: number;

    const req = () => request(app.getHttpServer());
    const login = async (u: string, p: string): Promise<string> =>
      (await req().post('/auth/login').send({ username: u, password: p })).headers['set-cookie'][0].split(';')[0];

    /** 名单外 u2 的 404 必须与「项目不存在」逐字同形（管理动作同样不泄露存在性） */
    const assertNotFound = (r: request.Response) => {
      expect(r.status).toBe(404);
      expect(r.body).toEqual({ statusCode: 404, message: '项目不存在' });
    };

    beforeAll(async () => {
      process.env.KB_PG_DB = 'kb_test';
      process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 7).toString('base64');
      process.env.KB_SESSION_SECRET ||= 'it-secret';
      const cfg = loadPlatformConfig(process.cwd());
      ds = createDataSource(cfg.pg, { database: 'kb_test' });
      await ds.initialize();
      await ds.runMigrations();
      const bcrypt = (await import('bcryptjs')).default;
      const hash = await bcrypt.hash('pw-dlg', 4);
      await ds.query(
        `INSERT INTO users (username, password_hash, role) VALUES
          ('it-dlg-admin', $1, 'admin'), ('it-dlg-u1', $1, 'user'), ('it-dlg-u2', $1, 'user')
         ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [hash],
      );
      const ids = (await ds.query(
        `SELECT id, username FROM users WHERE username IN ('it-dlg-admin','it-dlg-u1','it-dlg-u2')`,
      )) as Array<{ id: number; username: string }>;
      const idOf = (u: string) => Number(ids.find((r) => r.username === u)!.id);
      await ds.query(`INSERT INTO products (slug, name) VALUES ('it-dlg-p', '委托矩阵产品') ON CONFLICT DO NOTHING`);
      await ds.query(
        `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
         SELECT id, 'it-dlg-proj', '委托矩阵项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-dlg-p'
         ON CONFLICT DO NOTHING`,
      );
      pid = Number(((await ds.query(
        `SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='it-dlg-p' AND p.slug='it-dlg-proj'`,
      )) as Array<{ id: number }>)[0].id);
      // 名单只给 u1（u1 = 项目管理员；u2 名单外）
      await ds.query(
        `INSERT INTO project_user_access (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [pid, idOf('it-dlg-u1')],
      );

      app = await NestFactory.create(AppModule, { logger: false });
      app.useGlobalPipes(new (await import('@nestjs/common')).ValidationPipe({ whitelist: true, transform: true }));
      app.use(session({
        name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
        store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
        cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: SESSION_TTL_MS },
      }));
      await app.init();
      adminCookie = await login('it-dlg-admin', 'pw-dlg');
      u1Cookie = await login('it-dlg-u1', 'pw-dlg');
      u2Cookie = await login('it-dlg-u2', 'pw-dlg');
    }, 120_000);

    afterAll(async () => {
      // 清理本 describe 触发产生的同步 job（IT 不启 worker，job 只挂起；sync-trigger 同款清理）
      try {
        const cfg = loadPlatformConfig(process.cwd());
        const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
        const job = await q.getJob(syncJobId(pid)).catch(() => null);
        if (job) await job.remove().catch(() => undefined);
        await q.close();
      } catch { /* redis 不可达时跳过清理 */ }
      await ds?.query(`DELETE FROM users WHERE username LIKE 'it-dlg-%'`).catch(() => undefined);
      await ds?.query(`DELETE FROM projects p USING products pr WHERE p.product_id=pr.id AND pr.slug='it-dlg-p'`).catch(() => undefined);
      await ds?.query(`DELETE FROM products WHERE slug='it-dlg-p'`).catch(() => undefined);
      await app?.close();
      await ds?.destroy();
    });

    // —— 1.2：类级 @Roles('admin') 兜底面不受影响（import 不动）——
    it('import 兜底：u1（名单内）与 u2（名单外）一律 403「需要管理员权限」，同码同文案（RolesGuard 先行于守卫）', async () => {
      for (const c of [u1Cookie, u2Cookie]) {
        const r = await req().post(`/admin/projects/${pid}/import`).set('Cookie', c);
        expect(r.status).toBe(403);
        expect(r.body).toEqual({ statusCode: 403, message: '需要管理员权限' });
      }
    });

    it('未登录触发 sync → 401（SessionsGuard 先行）', async () => {
      expect((await req().post(`/admin/projects/${pid}/sync`)).status).toBe(401);
    });
  });
  ```

- [x] **Step 2: 跑测试确认通过**（当前代码上 import 本就 403、未登录本就 401——回归钉应直接绿）

  Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism`
  Expected: PASS（既有 describe + 新 describe 全绿）。

- [x] **Step 3: Commit**

  ```bash
  git add apps/api/test/auth-matrix.int.spec.ts
  git commit -m "test(api): delegation 矩阵夹具（it-dlg- 三账号）+ import 兜底与未登录回归钉

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** delegation describe 建立且两条回归用例绿；夹具自建自清（it-dlg- 前缀）。

---

### Task 2.1: sync.controller 三路由挂守卫（import 保持 admin-only）

**Files:**
- Modify: `apps/api/src/sync/sync.controller.ts:1-45`
- Test: `apps/api/test/auth-matrix.int.spec.ts`（delegation describe 追加用例）

**Interfaces:**
- Consumes: `ProjectAccessGuard`（1.1 验证过的挂法）；delegation 夹具（1.2）。
- Produces: `POST /admin/projects/:id/sync`、`POST :id/reindex`、`GET :id/events` 对「admin ∨ 名单内」开放；`GET :id/events` 响应形状不变（`SyncEventViewDto[]`）。

- [x] **Step 1: 写失败测试**——delegation describe 内、`import 兜底`用例之后追加：
  ```ts
  // —— 2.1：sync/reindex/events 开放（名单内=项目管理员）——
  it('u1（项目管理员）POST sync → 202 且 jobId 幂等；reindex 同 jobId（单飞行合并）', async () => {
    const r1 = await req().post(`/admin/projects/${pid}/sync`).set('Cookie', u1Cookie);
    expect(r1.status).toBe(202);
    expect(r1.body.jobId).toBe(syncJobId(pid));
    const r2 = await req().post(`/admin/projects/${pid}/reindex`).set('Cookie', u1Cookie);
    expect(r2.status).toBe(202);
    expect(r2.body.jobId).toBe(syncJobId(pid));
  });

  it.each([
    ['POST :id/sync', (c: string) => req().post(`/admin/projects/${pid}/sync`).set('Cookie', c)],
    ['POST :id/reindex', (c: string) => req().post(`/admin/projects/${pid}/reindex`).set('Cookie', c)],
    ['GET :id/events', (c: string) => req().get(`/admin/projects/${pid}/events`).set('Cookie', c)],
  ] as Array<[string, (c: string) => request.Test]>)('%s：u2（名单外）→ 404 与「项目不存在」逐字同形', async (_n, doReq) => {
    assertNotFound(await doReq(u2Cookie));
  });

  it('u1 GET :id/events → 200（数组形状；夹具无事件时空数组合法）', async () => {
    const r = await req().get(`/admin/projects/${pid}/events?limit=5`).set('Cookie', u1Cookie);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body)).toBe(true);
  });
  ```

- [x] **Step 2: 跑测试确认失败**

  Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts --no-file-parallelism`
  Expected: 新用例 FAIL——u1 得 403（类级 @Roles('admin') 仍在拒 user），u2 得 403 而非 404。

- [x] **Step 3: 实现**——`apps/api/src/sync/sync.controller.ts`：

  3a. import 改两行：
  ```ts
  import { Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
  ```
  在 `import { Roles } from '../auth/roles.decorator';` 之后新增：
  ```ts
  import { ProjectAccessGuard } from '../projects/access.guard';
  ```

  3b. 三个方法各加两行装饰器（`import` 方法与类级 `@Roles('admin')` 一字不动）：
  ```ts
  @Post(':id/sync')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async sync(@Param('id', ParseIntPipe) id: number) {
    return { jobId: await this.queue.enqueueSync(id, 'auto') };
  }

  @Post(':id/reindex')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async reindex(@Param('id', ParseIntPipe) id: number) {
    return { jobId: await this.queue.enqueueSync(id, 'reindex') };
  }

  @Get(':id/events')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  async events(@Param('id', ParseIntPipe) id: number, @Query('limit') limit = '100'): Promise<SyncEventViewDto[]> {
  ```
  （方法体全部不变。）

- [x] **Step 4: 跑测试确认通过**

  Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts apps/api/test/sync-trigger.int.spec.ts --no-file-parallelism`
  Expected: PASS——delegation 用例全绿；sync-trigger 既有用例不受影响（其「user 触发 → 403」打的是 **import**，本任务未动）。

- [x] **Step 5: Commit**

  ```bash
  git add apps/api/src/sync/sync.controller.ts apps/api/test/auth-matrix.int.spec.ts
  git commit -m "feat(api): sync/reindex/events 对项目管理员开放（方法级双装饰器；import 保持 admin-only）

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** u1 三路由 202/200、u2 三路由 404 逐字同形、import 回归仍绿、sync-trigger 既有用例仍绿。

---

### Task 2.2: projects PATCH 字段分级（INFRA_FIELDS 原子拒绝）

**Files:**
- Modify: `apps/api/src/projects/projects.service.ts:185`（update 签名 + 顶部闸）+ 模块级新常量
- Modify: `apps/api/src/projects/projects.controller.ts:13`（双装饰器 + actor）
- Create: `apps/api/src/projects/projects-delegation.spec.ts`（单测）
- Modify: `apps/api/test/projects-config.int.spec.ts:299-307`（既有断言 403 → 404 同形）
- Test: `apps/api/test/auth-matrix.int.spec.ts`（delegation describe 追加用例）

**Interfaces:**
- Consumes: `SessionUser`（`apps/api/src/auth/sessions.guard.ts:8`，`{id, username, role}`）；delegation 夹具（1.2）。
- Produces:
  - `export const INFRA_FIELDS = ['name', 'svnUrl', 'credentials', 'hookToken'] as const;`（projects.service.ts 模块级导出，单一来源；单测直接 import）
  - `ProjectsService.update(id: number, dto: UpdateProjectDto, actor: SessionUser): Promise<ProjectViewDto>`（第三参必填；唯一调用方是控制器）

- [x] **Step 1: 写失败单测**——新建 `apps/api/src/projects/projects-delegation.spec.ts`：
  ```ts
  import 'reflect-metadata';
  import { BadRequestException, HttpException } from '@nestjs/common';
  import type { DataSource } from 'typeorm';
  import { describe, expect, it, vi } from 'vitest';
  import type { SessionUser } from '../auth/sessions.guard';
  import { INFRA_FIELDS, ProjectsService } from './projects.service';

  /**
   * update 字段分级闸（project-admin-delegation design §3）的单测：
   * 非 admin 提交任一 INFRA_FIELDS 字段 → 403 且**零查库**（先于任何 SET 构造）；
   * 配置字段对项目管理员放行且钳位语义不变。fake DataSource 只记调用不落库——
   * 「零落库」在这里的严格形态是 calls.length === 0（连存量读回都没有）。
   */
  const admin: SessionUser = { id: 1, username: 'a', role: 'admin' };
  const manager: SessionUser = { id: 2, username: 'm', role: 'user' };

  /** update 成功路径末尾 this.get(id) 的 SELECT 回这一行（toViewRow 需要的全列形状） */
  const VIEW_ROW = {
    id: 7, slug: 's', name: 'n', svn_url: 'https://svn.example/x', cred_enc: null, cred_username_masked: null,
    has_cert: false, has_client_cert: false, status: 'ready', index_status: 'ready', last_synced_rev: null,
    error_msg: null, watch_interval_sec: null, quiet_hours: null, auto_review: false, default_reviewer_ids: null,
    review_timeout_hours: null, review_escalate_hours: null, ai_review_enabled: false, ai_engine: 'llm-rag',
    llm_summary_enabled: false, hook_token_masked: null, product_slug: 'p',
  };

  function makeService() {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const ds = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return sql.startsWith('UPDATE') ? [{ id: VIEW_ROW.id }] : [VIEW_ROW];
      }),
    } as unknown as DataSource;
    return { service: new ProjectsService(ds), calls };
  }

  describe('INFRA_FIELDS 常量（向前兼容规则的锚点）', () => {
    it('恰为四个基础设施字段', () => {
      expect([...INFRA_FIELDS]).toEqual(['name', 'svnUrl', 'credentials', 'hookToken']);
    });
  });

  describe('update 字段分级闸：项目管理员（非 admin）', () => {
    it.each([...INFRA_FIELDS])('提交 %s → 403「需要管理员权限」且零查库（零部分落库）', async (field) => {
      const { service, calls } = makeService();
      // 每个字段给一个「提交了」的值：string 字段给新值、credentials/hookToken 给 null（null 也是提交）
      const body: Record<string, unknown> =
        field === 'name' ? { name: 'x' }
        : field === 'svnUrl' ? { svnUrl: 'https://svn.example/y' }
        : field === 'credentials' ? { credentials: null }
        : { hookToken: null };
      try {
        await service.update(7, body as never, manager);
        throw new Error('应抛 403');
      } catch (e) {
        expect(e).toBeInstanceOf(HttpException);
        expect((e as HttpException).getStatus()).toBe(403);
        expect((e as HttpException).message).toBe('需要管理员权限');
      }
      expect(calls.length).toBe(0);
    });

    it('混合提交（name + watchIntervalSec）→ 403 整体拒绝，配置字段一并不落', async () => {
      const { service, calls } = makeService();
      try { await service.update(7, { name: 'x', watchIntervalSec: 30 } as never, manager); throw new Error('应抛 403'); }
      catch (e) { expect((e as HttpException).getStatus()).toBe(403); }
      expect(calls.length).toBe(0);
    });

    it('只发配置字段 → 放行：SQL 只含配置列且钳位生效（watchIntervalSec 5 → 10）', async () => {
      const { service, calls } = makeService();
      const view = await service.update(7, { watchIntervalSec: 5, autoReview: true } as never, manager);
      expect(calls[0].sql).toContain('watch_interval_sec');
      expect(calls[0].params[0]).toBe(10);   // 钳位 [10,86400]：回显的值 = 生效的值
      expect(calls[0].sql).not.toMatch(/svn_url|cred_enc|hook_token_enc/);
      expect(calls[0].sql).not.toMatch(/name=\$/);
      expect(view.watchIntervalSec).toBe(10);
      expect(view.autoReview).toBe(true);
    });

    it('空对象 → 既有 400「无可更新字段」（分级闸不吞既有校验）', async () => {
      const { service } = makeService();
      await expect(service.update(7, {} as never, manager)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('update 字段分级闸：admin 全字段通行', () => {
    it('admin 提交 name → 不被闸拦截（SET 含 name 列）', async () => {
      const { service, calls } = makeService();
      await service.update(7, { name: '新名' } as never, admin);
      expect(calls[0].sql).toContain('name=$1');
    });
  });
  ```

- [x] **Step 2: 跑单测确认失败**

  Run: `pnpm vitest run apps/api/src/projects/projects-delegation.spec.ts`
  Expected: FAIL——`INFRA_FIELDS` 未导出（import 报错）或 update 仍收两参。

- [x] **Step 3: 实现 service**——`apps/api/src/projects/projects.service.ts`：

  3a. import 区（第 19 行 clamp/dto import 之后）新增：
  ```ts
  import type { SessionUser } from '../auth/sessions.guard';
  ```

  3b. 模块级（`PreparedCred` interface 之后、`@Injectable()` 之前）新增常量：
  ```ts
  /**
   * 基础设施字段（project-admin-delegation design §3）：仅 admin 可改，集中常量单一来源。
   * **向前兼容规则**：未来 PATCH 新增管理字段默认进本清单，显式委托才移出——
   * 防止新字段自动向项目管理员开放。
   */
  export const INFRA_FIELDS = ['name', 'svnUrl', 'credentials', 'hookToken'] as const;
  ```

  3c. `update`（现第 185 行）签名与函数顶部加闸：
  ```ts
  async update(id: number, dto: UpdateProjectDto, actor: SessionUser): Promise<ProjectViewDto> {
    // 字段分级前置闸（design §3）：非 admin 提交任一基础设施字段 → 403 整体拒绝，零部分落库
    // （先于任何 SET 构造与查库）。文案与 RolesGuard 一致；名单外用户已被守卫 404 同形先行拦截，
    // 这里的 403 只落在「名单内、知道项目存在」的项目管理员身上——无需伪装成 404。
    if (actor.role !== 'admin' && INFRA_FIELDS.some((f) => (dto as Record<string, unknown>)[f] !== undefined)) {
      throw new HttpException('需要管理员权限', HttpStatus.FORBIDDEN);
    }
    const sets: string[] = [];
    ...(以下一字不动)
  ```

- [x] **Step 4: 实现控制器**——`apps/api/src/projects/projects.controller.ts` 整体替换为：
  ```ts
  import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
  import type { Request } from 'express';
  import { Roles } from '../auth/roles.decorator';
  import type { SessionUser } from '../auth/sessions.guard';
  import { CreateProjectDto, UpdateProjectDto } from './dto';
  import { ProjectAccessGuard } from './access.guard';
  import { ProjectsService } from './projects.service';

  @Controller('admin/projects')
  @Roles('admin')
  export class ProjectsController {
    constructor(private readonly projects: ProjectsService) {}
    @Get() list() { return this.projects.list(); }
    @Post() create(@Body() dto: CreateProjectDto) { return this.projects.create(dto); }
    @Get(':id') get(@Param('id', ParseIntPipe) id: number) { return this.projects.get(id); }
    /** PATCH 字段分级（project-admin-delegation design §3）：基础设施字段仅 admin（service 原子拒绝），
     *  9 个配置字段对项目管理员开放；actor 与 UsersController.update 同款取自 req.user。 */
    @Patch(':id')
    @Roles('admin', 'user')
    @UseGuards(ProjectAccessGuard)
    update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProjectDto, @Req() req: Request) {
      return this.projects.update(id, dto, req.user as SessionUser);
    }
  }
  ```

- [x] **Step 5: 跑单测确认通过**

  Run: `pnpm vitest run apps/api/src/projects/projects-delegation.spec.ts`
  Expected: PASS 全绿。

- [x] **Step 6: 写集成用例**——delegation describe 追加（2.1 用例之后）：
  ```ts
  // —— 2.2：PATCH 字段分级 ——
  it('u1 PATCH 仅配置字段（watchIntervalSec=5, autoReview=true）→ 200；回显钳位到 10，DB 落真值', async () => {
    const r = await req().patch(`/admin/projects/${pid}`).set('Cookie', u1Cookie).send({ watchIntervalSec: 5, autoReview: true });
    expect(r.status).toBe(200);
    expect(r.body.watchIntervalSec).toBe(10);
    expect(r.body.autoReview).toBe(true);
    const row = (await ds.query(`SELECT watch_interval_sec, auto_review FROM projects WHERE id=$1`, [pid]))[0];
    expect(row.watch_interval_sec).toBe(10);
    expect(row.auto_review).toBe(true);
  });

  it('u1 PATCH 基础设施字段（name）→ 403「需要管理员权限」且零落库', async () => {
    const before = (await ds.query(`SELECT name, watch_interval_sec FROM projects WHERE id=$1`, [pid]))[0];
    const r = await req().patch(`/admin/projects/${pid}`).set('Cookie', u1Cookie).send({ name: '越权改名' });
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ statusCode: 403, message: '需要管理员权限' });
    expect((await ds.query(`SELECT name, watch_interval_sec FROM projects WHERE id=$1`, [pid]))[0]).toEqual(before);
  });

  it('u1 PATCH 混合提交（hookToken + autoReview）→ 403 整体拒绝（配置字段一并不落）', async () => {
    const r = await req().patch(`/admin/projects/${pid}`).set('Cookie', u1Cookie)
      .send({ hookToken: 'a'.repeat(20), autoReview: false });
    expect(r.status).toBe(403);
    const row = (await ds.query(`SELECT auto_review, hook_token_enc FROM projects WHERE id=$1`, [pid]))[0];
    expect(row.auto_review).toBe(true);        // 上一用例写入的值未被本次动过
    expect(row.hook_token_enc).toBeNull();
  });

  it('u2 PATCH 任意字段 → 404 与「项目不存在」逐字同形', async () => {
    assertNotFound(await req().patch(`/admin/projects/${pid}`).set('Cookie', u2Cookie).send({ autoReview: true }));
  });

  it('admin PATCH name → 200（admin 全字段通行，既有面不变）', async () => {
    const r = await req().patch(`/admin/projects/${pid}`).set('Cookie', adminCookie).send({ name: '委托矩阵项目（admin 改名）' });
    expect(r.status).toBe(200);
    expect(r.body.name).toBe('委托矩阵项目（admin 改名）');
  });
  ```

- [x] **Step 7: 修正既有断言**——`apps/api/test/projects-config.int.spec.ts` 第 299-307 行（夹具用户 `pu9` 不在名单）：
  ```ts
  it('user 角色 PATCH（名单外）→ 404 与「项目不存在」同形且无副作用（project-admin-delegation）', async () => {
    const before = (await row()).watch_interval_sec;
    expect(before).toBe(30);   // 夹具非空
    const r = await request(app.getHttpServer()).patch(`/admin/projects/${pid}`)
      .set('Cookie', userCookie).send({ watchIntervalSec: 999, autoReview: true });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ statusCode: 404, message: '项目不存在' });
    expect((await row()).watch_interval_sec).toBe(30);
    expect((await row()).auto_review).toBe(false);
  });
  ```

- [x] **Step 8: 跑集成确认通过**

  Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts apps/api/test/projects-config.int.spec.ts apps/api/test/projects-api.int.spec.ts --no-file-parallelism`
  Expected: PASS（projects-api 的「user POST /admin/projects → 403」不受影响——create 仍类级 admin-only）。

- [x] **Step 9: Commit**（task 2.2 交付提交：67c7bbc）

  ```bash
  git add apps/api/src/projects/projects.service.ts apps/api/src/projects/projects.controller.ts \
          apps/api/src/projects/projects-delegation.spec.ts \
          apps/api/test/auth-matrix.int.spec.ts apps/api/test/projects-config.int.spec.ts
  git commit -m "feat(api): PATCH 字段分级——INFRA_FIELDS 原子 403（零落库），9 配置字段对项目管理员开放

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** 单测矩阵绿（4 字段×403 零查库 / 混合拒绝 / 配置放行钳位 / admin 通行）；集成矩阵绿（u1 200+钳位回显+DB 真值、u1 name 403 零落库、u2 404 同形）；projects-config 既有用例改写后绿。

---

### Task 2.3: access 名单面开放 + 审计 detail 补 actor

**Files:**
- Modify: `apps/api/src/projects/access.controller.ts`（GET/PUT 双装饰器 + replace 传 actor；类头注释更新）
- Modify: `apps/api/src/projects/access.service.ts:45`（replace 第三参 actor + 审计 detail）
- Modify: `packages/kb-core/src/audit.ts:13-14`（仅注释：detail 白名单补 actor）
- Test: `apps/api/src/projects/access.service.spec.ts`（扩展 replace 审计 actor 单测）
- Modify: `apps/api/test/project-access-admin.int.spec.ts:103-110`（403 → 404 同形）+ 文件末尾追加项目管理员场景
- Test: `apps/api/test/auth-matrix.int.spec.ts`（delegation describe 追加用例）

**Interfaces:**
- Consumes: `SessionUser`；`writeAudit`（kb-core，detail 会 `JSON.stringify` 进 params[3]——单测据此断言）。
- Produces: `AccessService.replace(projectId: number, rawUserIds: unknown, actor: SessionUser): Promise<AccessView>`（第三参必填；唯一调用方是控制器）；审计 detail 白名单 `{action, actor: {id, username, role}, added, removed}`。

- [x] **Step 1: 写失败单测**——`apps/api/src/projects/access.service.spec.ts` 顶部 import 区改为：
  ```ts
  import 'reflect-metadata';
  import { BadRequestException } from '@nestjs/common';
  import { describe, expect, it } from 'vitest';
  import type { SessionUser } from '../auth/sessions.guard';
  import { AccessService, parseUserIds } from './access.service';
  ```
  文件末尾追加：
  ```ts
  /** replace 审计 actor 单测（project-admin-delegation design §5）：fake 连接只记调用不落库；
   *  writeAudit 把 detail JSON.stringify 进 INSERT 的 params[3]——据此断言白名单形状。 */
  describe('replace 审计 detail 含操作者 actor（project-admin-delegation）', () => {
    const manager: SessionUser = { id: 9, username: 'mgr', role: 'user' };

    it('整体替换的审计 detail = {action, actor:{id,username,role}, added, removed}——无敏感材料', async () => {
      const calls: Array<{ sql: string; params: unknown[] }> = [];
      let puaSelects = 0;
      const conn = {
        async query(sql: string, params: unknown[] = []) {
          calls.push({ sql, params });
          if (sql.includes('FROM projects WHERE id')) return [{ id: 1 }];
          if (sql.includes('FROM project_user_access pua')) {
            puaSelects += 1;
            // 第 1 次 = 事务内旧名单查询（回 u5）；第 2 次 = 事务内 selectUsers 回显（替换后名单）
            return puaSelects === 1 ? [{ user_id: 5, username: 'u5', created_at: new Date() }] : [];
          }
          if (sql.includes('FROM users WHERE id = ANY')) {
            return [{ id: 5, username: 'u5' }, { id: 7, username: 'u7' }];
          }
          return []; // INSERT/DELETE 与审计 INSERT
        },
        async transaction<T>(fn: (mgr: unknown) => Promise<T>) { return fn(conn); },
      };
      const service = new AccessService(conn as never);
      await service.replace(1, [5, 7], manager);

      const audit = calls.find((c) => c.sql.includes('INSERT INTO sync_events'));
      expect(audit).toBeDefined();
      const detail = JSON.parse(String(audit!.params[3])) as Record<string, unknown>;
      expect(detail.action).toBe('set');
      expect(detail.actor).toEqual({ id: 9, username: 'mgr', role: 'user' });
      expect(JSON.stringify(detail.added)).toBe(JSON.stringify([{ id: 7, username: 'u7' }]));
      expect(JSON.stringify(detail.removed)).toBe('[]');
      const s = JSON.stringify(detail);
      for (const key of ['password', 'email', 'hash', 'cred', 'token']) expect(s).not.toContain(key);
    });
  });
  ```

- [x] **Step 2: 跑单测确认失败**

  Run: `pnpm vitest run apps/api/src/projects/access.service.spec.ts`
  Expected: FAIL——replace 现收两参（第三参 actor 报 arity/undefined 读取错误）。

- [x] **Step 3: 实现 service**——`apps/api/src/projects/access.service.ts`：

  3a. import 区加：`import type { SessionUser } from '../auth/sessions.guard';`

  3b. `replace`（第 45 行）签名与审计段（第 81-85 行）：
  ```ts
  /** 整体替换：先全校验，再在一个事务里 精确增删 + 级联删订阅 + 审计（design §5.1/§5.2/§5.3）。
   *  actor（project-admin-delegation design §5）：操作者标识进审计 detail——admin 与项目管理员可追责区分。 */
  async replace(projectId: number, rawUserIds: unknown, actor: SessionUser): Promise<AccessView> {
  ```
  审计段改为：
  ```ts
      // 审计（硬约束 1：detail 白名单 {action, actor:{id,username,role}, added, removed}——无敏感材料）
      const addedNames = await this.namesOf(mgr as unknown as DataSource, addedIds);
      await writeAudit(mgr, projectId, 'project-access', 'ok', {
        action: 'set',
        actor: { id: actor.id, username: actor.username, role: actor.role },
        added: addedIds.map((id) => ({ id, username: addedNames.get(id) ?? '' })),
        removed: removed.map((r) => ({ id: r.user_id, username: r.username })),
      });
  ```

  3c. `packages/kb-core/src/audit.ts` 第 13-14 行注释同步（仅注释）：
  ```ts
  // 'project-access'：项目可访问用户名单变更（group-project-access；project-admin-delegation 补 actor）。
  // detail 白名单 {action, actor:{id,username,role}, added:[{id,username}], removed:[{id,username}]}——无密码/邮箱/凭据材料。
  ```

- [x] **Step 4: 实现控制器**——`apps/api/src/projects/access.controller.ts` 整体替换为：
  ```ts
  import { Body, Controller, Get, Param, ParseIntPipe, Put, Req, UseGuards } from '@nestjs/common';
  import type { Request } from 'express';
  import { Roles } from '../auth/roles.decorator';
  import type { SessionUser } from '../auth/sessions.guard';
  import { ProjectAccessGuard } from './access.guard';
  import { AccessService, type AccessView } from './access.service';

  /** PUT body：整体替换的名单（校验在服务层，错误一律中文） */
  interface PutAccessDto {
    userIds?: unknown;
  }

  /**
   * 项目可访问用户名单管理（design §5.1）。挂 admin/projects；类级 @Roles('admin') 兜底，
   * GET/PUT 方法级开放给项目管理员（project-admin-delegation design §2：名单内用户可自管名单，
   * 方法级 @Roles('admin','user') + ProjectAccessGuard，名单外 404 同形）。
   * PUT 是整体替换：body.userIds 就是该项目替换后的全部名单（空数组 = 清空 → 收紧为仅 admin）。
   */
  @Controller('admin/projects')
  @Roles('admin')
  export class AccessController {
    constructor(private readonly access: AccessService) {}

    @Get(':id/access')
    @Roles('admin', 'user')
    @UseGuards(ProjectAccessGuard)
    list(@Param('id', ParseIntPipe) id: number): Promise<AccessView> {
      return this.access.list(id);
    }

    @Put(':id/access')
    @Roles('admin', 'user')
    @UseGuards(ProjectAccessGuard)
    replace(@Param('id', ParseIntPipe) id: number, @Body() dto: PutAccessDto, @Req() req: Request): Promise<AccessView> {
      return this.access.replace(id, dto?.userIds, req.user as SessionUser);
    }
  }
  ```
  （2.4 会在同一文件加 `listUsers`。）

- [x] **Step 5: 跑单测确认通过**

  Run: `pnpm vitest run apps/api/src/projects/access.service.spec.ts`
  Expected: PASS（parseUserIds 既有用例 + 新 actor 用例）。

- [x] **Step 6: 修正既有断言**——`apps/api/test/project-access-admin.int.spec.ts` 第 103-110 行（该时点名单为空，userA 名单外）：
  ```ts
  it('名单外用户调用 → 404 与「项目不存在」同形且不产生任何副作用（delta spec「名单外用户调用」）', async () => {
    const g = await req().get(`/admin/projects/${pid}/access`).set('Cookie', userACookie);
    expect(g.status).toBe(404);
    expect(g.body).toEqual({ statusCode: 404, message: '项目不存在' });
    const p = await req().put(`/admin/projects/${pid}/access`).set('Cookie', userACookie).send({ userIds: [aId] });
    expect(p.status).toBe(404);
    expect(p.body).toEqual({ statusCode: 404, message: '项目不存在' });
    const n = await ds.query(`SELECT count(*)::int AS n FROM project_user_access WHERE project_id=$1`, [pid]);
    expect((n[0] as { n: number }).n).toBe(0);
  });
  ```

- [x] **Step 7: 追加项目管理员场景**——同一文件 describe 末尾（「PUT 空数组 → 清空名单」用例之后）追加：
  ```ts
  // —— project-admin-delegation：项目管理员维护名单（delta spec「项目管理员维护名单/移除自己」）——
  it('A（项目管理员）PUT {B,C} → 语义与 admin 一致；审计 actor=A；A 自移出后立即失权、订阅级联清除', async () => {
    // 前置：admin 恢复名单 {A,B}，并给 A 建一条本项目订阅（级联删除的靶子）
    await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [aId, bId] });
    await ds.query(`INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1, $2, '')`, [aId, pid]);

    const r = await req().put(`/admin/projects/${pid}/access`).set('Cookie', userACookie).send({ userIds: [bId, cId] });
    expect(r.status).toBe(200);
    expect((r.body.users as Array<{ userId: number }>).map((u) => u.userId).sort()).toEqual([bId, cId].sort());

    // 审计记录操作者为项目管理员 A（白名单字段，无敏感材料）
    const audit = (await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='project-access' ORDER BY id DESC LIMIT 1`, [pid],
    )) as Array<{ detail: Record<string, unknown> }>;
    expect(audit[0].detail.actor).toEqual({ id: aId, username: 'it-paa-a', role: 'user' });

    // A 自移出：立即失权（详情 404 同形）+ 订阅级联清除
    expect((await req().get(`/projects/${pid}`).set('Cookie', userACookie)).status).toBe(404);
    const n = await ds.query(`SELECT count(*)::int AS n FROM subscriptions WHERE user_id=$1 AND project_id=$2`, [aId, pid]);
    expect((n[0] as { n: number }).n).toBe(0);
    // 收尾：admin 恢复 {A,B,C} 之外的干净态不必要——afterAll 按前缀清库
  });
  ```
  注意：既有用例「审计行：detail 白名单只有 id/username」在第 153 行对**当时已产生的**审计行断言白名单，追加用例在其后执行，互不影响。

- [x] **Step 8: delegation describe 追加**（2.2 用例之后）：
  ```ts
  // —— 2.3：名单面开放 ——
  it.each([
    ['GET :id/access', (c: string) => req().get(`/admin/projects/${pid}/access`).set('Cookie', c)],
    ['PUT :id/access', (c: string) => req().put(`/admin/projects/${pid}/access`).set('Cookie', c).send({ userIds: [] })],
  ] as Array<[string, (c: string) => request.Test]>)('%s：u2（名单外）→ 404 逐字同形且无副作用', async (_n, doReq) => {
    assertNotFound(await doReq(u2Cookie));
    const n = await ds.query(`SELECT count(*)::int AS n FROM project_user_access WHERE project_id=$1`, [pid]);
    expect((n[0] as { n: number }).n).toBe(1); // 名单仍只有 u1（PUT 被 404 拦住，未清空）
  });

  it('u1（项目管理员）GET :id/access → 200 回显当前名单', async () => {
    const r = await req().get(`/admin/projects/${pid}/access`).set('Cookie', u1Cookie);
    expect(r.status).toBe(200);
    expect((r.body.users as Array<{ username: string }>).map((u) => u.username)).toEqual(['it-dlg-u1']);
  });
  ```

- [x] **Step 9: 跑集成确认通过**

  Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts apps/api/test/project-access-admin.int.spec.ts apps/api/test/project-access-body.int.spec.ts --no-file-parallelism`
  Expected: PASS。

- [x] **Step 10: Commit**

  ```bash
  git add apps/api/src/projects/access.controller.ts apps/api/src/projects/access.service.ts \
          packages/kb-core/src/audit.ts apps/api/src/projects/access.service.spec.ts \
          apps/api/test/auth-matrix.int.spec.ts apps/api/test/project-access-admin.int.spec.ts
  git commit -m "feat(api): 名单面 GET/PUT 对项目管理员开放，审计 detail 补操作者 actor（白名单无敏感材料）

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** 审计 actor 单测绿；project-access-admin 全绿（含改写的 404 同形与新增 A 自管场景）；delegation 矩阵名单面绿。

---

### Task 2.4: 受限选人端点 GET /admin/projects/:id/access/users

**Files:**
- Modify: `apps/api/src/users/users.service.ts`（`UserPickerItem` + `listForPicker`）
- Verify: `apps/api/src/users/users.module.ts`（已 `exports: [UsersService]`——确认即可，**不改**）
- Modify: `apps/api/src/projects/projects.module.ts:10`（imports 加 UsersModule）
- Modify: `apps/api/src/projects/access.controller.ts`（新 GET 路由 + 注入 UsersService）
- Create: `apps/api/src/users/users.picker.spec.ts`（单测）
- Test: `apps/api/test/auth-matrix.int.spec.ts`（delegation describe 追加用例）

**Interfaces:**
- Consumes: `UsersModule`（已导出 `UsersService`）；`LIMIT = 50`（users.service.ts 既有模块级常量，复用）。
- Produces:
  - `export interface UserPickerItem { id: number; username: string }`（users.service.ts）
  - `UsersService.listForPicker(q?: string): Promise<UserPickerItem[]>`（trim + ILIKE + ORDER BY id + LIMIT 50；**不含** email/role/disabled）
  - `GET /admin/projects/:id/access/users?q=` → `UserPickerItem[]`（守卫同名单面：admin ∨ 名单内；名单外 404 同形）——web 任务 3.2 的 `searchAccessUsers` 依赖此形状。

- [x] **Step 1: 写失败单测**——新建 `apps/api/src/users/users.picker.spec.ts`：
  ```ts
  import 'reflect-metadata';
  import type { DataSource } from 'typeorm';
  import { describe, expect, it, vi } from 'vitest';
  import { UsersService } from './users.service';

  /** 受限选人（project-admin-delegation design §4）的字段收敛单测：
   *  fake DataSource 捕获 SQL——收敛是 SQL 层的属性（显式列），响应断言锁不住「以后有人改成 SELECT *」。 */
  function makeService() {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const ds = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return [{ id: 3, username: 'wang' }];
      }),
    } as unknown as DataSource;
    return { service: new UsersService(ds), calls };
  }

  describe('listForPicker：受限选人的字段收敛', () => {
    it('SQL 显式列只有 u.id/u.username——不含 email/role/disabled/password_hash，无 SELECT *', async () => {
      const { service, calls } = makeService();
      await service.listForPicker('w');
      expect(calls[0].sql).toContain('SELECT u.id, u.username FROM users');
      expect(calls[0].sql).not.toContain('SELECT *');
      for (const col of ['email', 'disabled', 'password_hash', ' u.role', ',role']) {
        expect(calls[0].sql).not.toContain(col);
      }
    });

    it('q 经 trim 后参数化传入（$1 占位），空 q 走 $1=\'\' 分支', async () => {
      const { service, calls } = makeService();
      await service.listForPicker('  wang  ');
      expect(calls[0].params).toEqual(['wang']);
      await service.listForPicker();
      expect(calls[1].params).toEqual(['']);
    });

    it('检索同收敛上限 LIMIT 50，按 id 升序（与管理端选人同范式）', async () => {
      const { service, calls } = makeService();
      await service.listForPicker();
      expect(calls[0].sql).toContain('ORDER BY u.id');
      expect(calls[0].sql).toContain('LIMIT 50');
    });

    it('返回行形状即 {id, username}', async () => {
      const { service } = makeService();
      expect(await service.listForPicker('w')).toEqual([{ id: 3, username: 'wang' }]);
    });
  });
  ```

- [x] **Step 2: 跑单测确认失败**

  Run: `pnpm vitest run apps/api/src/users/users.picker.spec.ts`
  Expected: FAIL——`listForPicker` 不是函数。

- [x] **Step 3: 实现 service**——`apps/api/src/users/users.service.ts`：

  3a. `UserAdminItem` interface 之后新增：
  ```ts
  /** 受限选人条目（project-admin-delegation design §4）：只有选人所需的 id/username——
   *  不含 email（PII）/role/disabled（全局管理面字段），更无 password_hash。 */
  export interface UserPickerItem {
    id: number;
    username: string;
  }
  ```

  3b. `list` 方法之后新增：
  ```ts
  /**
   * 受限选人（GET /admin/projects/:id/access/users）：项目管理员的选人面。
   * 与 list() 同检索范式（trim + ILIKE + ORDER BY id + LIMIT），但显式列只选 id/username——
   * 字段收敛即权限收敛：这个出口上不存在 email/role/disabled 可泄露。
   * 停用用户照常返回（名单允许停用用户、停用可逆，design §4）。
   */
  async listForPicker(q?: string): Promise<UserPickerItem[]> {
    const keyword = typeof q === 'string' ? q.trim() : '';
    return (await this.ds.query(
      `SELECT u.id, u.username FROM users u
        WHERE ($1 = '' OR u.username ILIKE '%' || $1 || '%')
        ORDER BY u.id
        LIMIT ${LIMIT}`,
      [keyword],
    )) as UserPickerItem[];
  }
  ```

- [x] **Step 4: 跑单测确认通过**

  Run: `pnpm vitest run apps/api/src/users/users.picker.spec.ts`
  Expected: PASS。

- [x] **Step 5: 模块装配**——`apps/api/src/projects/projects.module.ts`：
  ```ts
  import { Module } from '@nestjs/common';
  import { DbModule } from '../bootstrap/db.module';
  import { UsersModule } from '../users/users.module';
  import { AccessController } from './access.controller';
  import { AccessService } from './access.service';
  import { ProjectsController } from './projects.controller';
  import { ProjectsReadController } from './projects.read.controller';
  import { ProjectsService } from './projects.service';

  @Module({
    imports: [DbModule, UsersModule],   // UsersModule：受限选人（listForPicker）跨模块注入
    controllers: [ProjectsController, ProjectsReadController, AccessController],
    providers: [ProjectsService, AccessService],
  })
  export class ProjectsModule {}
  ```
  （users.module.ts 已 `exports: [UsersService]`，确认后不改。）

- [x] **Step 6: 控制器加路由**——`apps/api/src/projects/access.controller.ts`：
  import 区补 `Query`（并入第 1 行 common import）与 UsersService：
  ```ts
  import { UsersService, type UserPickerItem } from '../users/users.service';
  ```
  构造器改：
  ```ts
  constructor(
    private readonly access: AccessService,
    private readonly users: UsersService,
  ) {}
  ```
  `replace` 方法之后追加：
  ```ts
  /** 受限选人（design §4）：字段收敛的选人面（只回 id/username），admin 与项目管理员共用；
   *  守卫同名单面（名单外 404 同形）。既有 /admin/users?q= 保留给其它 admin 消费方。 */
  @Get(':id/access/users')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  listUsers(@Param('id', ParseIntPipe) id: number, @Query('q') q?: string): Promise<UserPickerItem[]> {
    return this.users.listForPicker(q);
  }
  ```

- [x] **Step 7: delegation describe 追加**（2.3 用例之后）：
  ```ts
  // —— 2.4：受限选人 ——
  it('u1 GET :id/access/users?q=it-dlg → 200；行形状收敛为 {id, username}（无 role/email/disabled）', async () => {
    const r = await req().get(`/admin/projects/${pid}/access/users`).set('Cookie', u1Cookie).query({ q: 'it-dlg' });
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThanOrEqual(3); // it-dlg-admin/u1/u2 都命中
    for (const row of r.body as Array<Record<string, unknown>>) {
      expect(Object.keys(row).sort()).toEqual(['id', 'username']);
    }
  });

  it('u2 GET :id/access/users → 404 逐字同形', async () => {
    assertNotFound(await req().get(`/admin/projects/${pid}/access/users`).set('Cookie', u2Cookie));
  });

  it('admin GET :id/access/users → 200（admin 同面可用）', async () => {
    const r = await req().get(`/admin/projects/${pid}/access/users`).set('Cookie', adminCookie);
    expect(r.status).toBe(200);
  });
  ```

- [x] **Step 8: 跑集成确认通过**

  Run: `KB_IT=1 pnpm vitest run apps/api/test/auth-matrix.int.spec.ts apps/api/test/users-admin.int.spec.ts --no-file-parallelism`
  Expected: PASS（users-admin 的「user GET /admin/users → 403」不受影响——全局用户管理不动）。

- [x] **Step 9: Commit**

  ```bash
  git add apps/api/src/users/users.service.ts apps/api/src/users/users.picker.spec.ts \
          apps/api/src/projects/projects.module.ts apps/api/src/projects/access.controller.ts \
          apps/api/test/auth-matrix.int.spec.ts
  git commit -m "feat(api): 受限选人端点 GET /admin/projects/:id/access/users（显式列 id/username，LIMIT 50）

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** 单测四条绿；delegation 矩阵选人面绿（u1 收敛形状逐键断言、u2 404 同形、admin 200）；users-admin 既有 403 面不变。

---

### Task 3.1: ProjectDetailView 门控换 canManage（四处一致）

**Files:**
- Modify: `apps/web/src/views/ProjectDetailView.vue`

**Interfaces:**
- Consumes: 既有 `p: ref<ProjectViewDto>()`（加载成功 ⇔ `GET /projects/:id` 过守卫 ⇔ admin ∨ 名单内）、`isAdmin: ref(false)`。
- Produces: `const canManage = computed(() => isAdmin.value || !!p.value);`——4.1 的 wiring pin 锁这个定义；404 态 `p === undefined` 自然无管理卡。

**验证方式：** 本任务无单测（仓内纪律：.vue 不做渲染单测）——`pnpm --filter @kb/web build`（vue-tsc）是类型防线，接线 pin 在 4.1 补。

- [x] **Step 1: 改 script**——`ProjectDetailView.vue`：

  1a. `const isAdmin = ref(false);`（第 104 行）之后新增：
  ```ts
  /** 项目管理员判定（project-admin-delegation design §6）：admin ∨ 项目可加载。
   *  p 加载成功 ⇔ GET /projects/:id 过守卫 ⇔ admin ∨ 名单内；404 态 p=undefined 自然无卡。 */
  const canManage = computed(() => isAdmin.value || !!p.value);
  ```

  1b. `refresh()` 内第 128 行 `if (isAdmin.value) events.value = ...` →
  ```ts
  if (canManage.value) events.value = (await api.get(`/admin/projects/${id}/events`)).data;
  ```

  1c. `onMounted`（第 244-249 行）改为（顺序调整是本任务的实质点：canManage 的「项目可加载」半边依赖 p，loadAccess 必须挪到 refresh 之后）：
  ```ts
  onMounted(async () => {
    isAdmin.value = (await api.get('/auth/me')).data.role === 'admin';
    await refresh();   // 先取项目行：canManage 的「项目可加载」半边依赖 p（404 态 → 无管理卡、不拉名单）
    if (canManage.value) await loadAccess();
    if (!notFound.value) timer = setInterval(refresh, 5000);   // 项目不存在时不再轮询
  });
  ```

- [x] **Step 2: 改 template 三处 v-if**（`isAdmin` → `canManage`）：
  - 第 38 行同步/重建按钮容器：`<div v-if="canManage" style="margin-top: 12px">`
  - 第 44 行 AI 初审卡：`<div v-if="canManage" class="ai-settings">`
  - 第 59 行可访问用户名单卡：`<div v-if="canManage" class="ai-settings">`

- [x] **Step 3: 同步注释口径**（同一文件，只动注释文字）：
  - 第 42 行 `AI 初审设置（admin）` → `AI 初审设置（admin 与项目管理员）`
  - 第 58 行 `可访问用户白名单（admin）` → `可访问用户白名单（admin 与项目管理员）`
  - 第 149 行 `—— AI 初审设置（admin）` → `（admin 与项目管理员）`
  - 第 176 行 `（admin，group-project-access）` → `（admin 与项目管理员，group-project-access）`
  - 第 199 行 loadAccess catch 注释 `非 admin（403）或项目已删：名单段本就 v-if="isAdmin"` → `项目已删（404）等异常：名单段本就 v-if="canManage"，空态即可，不打扰页面`

- [x] **Step 4: 构建验证**

  Run: `pnpm --filter @kb/web build`
  Expected: vue-tsc 0 错误 + vite build 成功。

- [x] **Step 5: Commit**（task 3.1 交付提交：59880c1）

  ```bash
  git add apps/web/src/views/ProjectDetailView.vue
  git commit -m "feat(web): 项目详情页管理卡门控换 canManage（admin ∨ 名单内），events/名单拉取同判定

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** 模板中不再有 `v-if="isAdmin"`（详情页）；构建绿；events 拉取与 loadAccess 都走 canManage。

---

### Task 3.2: 列表同步按钮全员 + api helper + 名单卡选人切换

**Files:**
- Modify: `apps/web/src/api.ts:389-405`（项目访问白名单 section 末尾追加）
- Modify: `apps/web/src/views/ProjectListView.vue:13-23`（操作列）
- Modify: `apps/web/src/views/ProjectDetailView.vue`（选人调用切换）
- Modify: `apps/web/src/views/project-entry-wiring.spec.ts:22-25`（既有导入/同步 pin 改写——否则本任务改动会让它红）

**Interfaces:**
- Consumes: `GET /admin/projects/:id/access/users`（2.4 已交付，响应形状 `UserPickerItem[]`）。
- Produces:
  - `export interface AccessUserOption { id: number; username: string }`（api.ts）
  - `export function searchAccessUsers(projectId: number, q: string): Promise<AccessUserOption[]>`（api.ts）——既有 `searchUsers`（/admin/users）**不动**，保留给其它 admin 消费方。

- [x] **Step 1: api.ts 新增 helper**——`putProjectAccess` 之后追加：
  ```ts
  /** 受限选人条目：GET /admin/projects/:id/access/users 返回形状（服务端 UserPickerItem 的 web 镜像） */
  export interface AccessUserOption {
    id: number;
    username: string;
  }

  /** 受限选人（project-admin-delegation）：名单卡选人走这里（字段收敛：只回 id/username，
   *  项目管理员可用）；既有 searchUsers（GET /admin/users）保留给其它 admin 选人消费方。 */
  export function searchAccessUsers(projectId: number, q: string): Promise<AccessUserOption[]> {
    return api.get<AccessUserOption[]>(`/admin/projects/${projectId}/access/users`, { params: q ? { q } : {} }).then((r) => r.data);
  }
  ```

- [x] **Step 2: ProjectListView 操作列拆分**——第 13-23 行替换为：
  ```vue
      <!-- 列对全员渲染：详情入口是只读页（服务端已按名单过滤），授权用户可进；
           导入是管理动作保持 admin-only；同步对登录用户全员开放（用户行=名单内项目=项目管理员，
           服务端已过滤，project-admin-delegation）。 -->
      <el-table-column label="操作" width="220">
        <template #default="{ row }">
          <el-button v-if="isAdmin" size="small" @click="trigger(row, 'import')">导入</el-button>
          <el-button size="small" @click="trigger(row, 'sync')">同步</el-button>
          <el-button size="small" text type="primary" @click="router.push(`/projects/${row.id}`)">详情</el-button>
        </template>
      </el-table-column>
  ```

- [x] **Step 3: ProjectDetailView 选人切换**（避免与本文件本地函数 `searchAccessUsers(q)` 同名冲突——本地防抖包装改名）：
  - 第 91 行 import 改：`searchUsers` → `searchAccessUsers`，`type UserAdminItem` → `type AccessUserOption`：
    ```ts
    import { api, getProjectAccess, putProjectAccess, searchAccessUsers, updateProjectAiConfig, type AccessUserOption, type AiEngineName, type CommitItem, type CommitsPage, type ProjectAccessItem } from '../api';
    ```
  - 第 182 行 `const accessOptions = ref<UserAdminItem[]>([]);` → `const accessOptions = ref<AccessUserOption[]>([]);`
  - 第 66 行模板绑定 `:remote-method="searchAccessUsers"` → `:remote-method="onSearchAccessUsers"`
  - 第 203-214 行本地函数改名并切端点：
    ```ts
    /** 选人远程搜索（300ms 防抖，走受限选人端点 GET /admin/projects/:id/access/users——
     *  字段收敛形态，项目管理员可用；UserManageView 的 /admin/users 是另一回事） */
    function onSearchAccessUsers(q: string): void {
      if (accessSearchTimer) clearTimeout(accessSearchTimer);
      accessSearchTimer = setTimeout(async () => {
        accessSearching.value = true;
        try {
          accessOptions.value = await searchAccessUsers(Number(id), q.trim());
        } finally {
          accessSearching.value = false;
        }
      }, 300);
    }
    ```

- [x] **Step 4: 改既有 wiring pin**——`apps/web/src/views/project-entry-wiring.spec.ts` 第 22-25 行用例替换为：
  ```ts
  it('导入保持 admin-only；同步对全员渲染（project-admin-delegation：用户行=名单内项目）', () => {
    expect(listSrc).toMatch(/<el-button v-if="isAdmin" size="small" @click="trigger\(row, 'import'\)">导入<\/el-button>/);
    expect(listSrc).toMatch(/<el-button size="small" @click="trigger\(row, 'sync'\)">同步<\/el-button>/);
    expect(listSrc).not.toMatch(/<template v-if="isAdmin">/);   // 不再整组包裹（同步不随导入收窄）
  });
  ```

- [x] **Step 5: 验证**——wiring spec + 构建：

  Run: `pnpm vitest run apps/web/src/views/project-entry-wiring.spec.ts && pnpm --filter @kb/web build`
  Expected: wiring PASS（改写后用例 + 其余既有用例）；vue-tsc 0 错误。

- [x] **Step 6: Commit**（task 3.2 交付提交：b236ab6）

  ```bash
  git add apps/web/src/api.ts apps/web/src/views/ProjectListView.vue \
          apps/web/src/views/ProjectDetailView.vue apps/web/src/views/project-entry-wiring.spec.ts
  git commit -m "feat(web): 列表同步按钮全员渲染（导入保持 admin）；名单卡选人切到受限选人端点 searchAccessUsers

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** 列表页同步按钮不再被 isAdmin 包裹、导入仍 isAdmin；详情页选人调用 `searchAccessUsers(Number(id), q)`；`searchUsers` 在 api.ts 原样保留；构建与 wiring spec 绿。

---

### Task 4.1: web wiring spec 扩展（delegation 接线 pin）

**Files:**
- Modify: `apps/web/src/views/project-entry-wiring.spec.ts`（末尾追加 describe）

**Interfaces:**
- Consumes: 3.1/3.2 落地的接线形态（`canManage` 定义、`onSearchAccessUsers`、api helper）。
- Produces: 五处门控 + helper + 列表按钮拆分的回归 pin（后续重构防线）。

**说明：** wiring spec 是 source-text 回归 pin（仓内先例：写于实现之后、把守未来重构），预期写完即绿——这不是 TDD 失败先行，而是接线纪律钉子。

- [x] **Step 1: 文件末尾追加**：
  ```ts
  describe('管理面委托接线（project-admin-delegation）', () => {
    const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');
    const listSrc = readFileSync(join(__dirname, 'ProjectListView.vue'), 'utf8');
    const apiSrc = readFileSync(join(__dirname, '..', 'api.ts'), 'utf8');

    it('详情页判定收敛到 canManage（admin ∨ 项目可加载），模板不再有 v-if="isAdmin"', () => {
      expect(detailSrc).toMatch(/const canManage = computed\(\(\) => isAdmin\.value \|\| !!p\.value\);/);
      expect(detailSrc).not.toMatch(/v-if="isAdmin"/);
    });

    it('四处门控一致：同步/重建、AI 初审卡、名单卡（模板 3 处）+ events 拉取与 loadAccess（script 2 处）', () => {
      expect(detailSrc.match(/v-if="canManage"/g)?.length).toBe(3);
      expect(detailSrc).toMatch(/if \(canManage\.value\) events\.value/);
      expect(detailSrc).toMatch(/if \(canManage\.value\) await loadAccess\(\);/);
    });

    it('名单卡选人切到受限选人端点（api.searchAccessUsers(Number(id), q)），本文件不再直调全局用户检索', () => {
      expect(detailSrc).toMatch(/:remote-method="onSearchAccessUsers"/);
      expect(detailSrc).toMatch(/await searchAccessUsers\(Number\(id\), q\.trim\(\)\)/);
      expect(detailSrc).not.toMatch(/[^s]searchUsers\(/);   // 不残留对 /admin/users 选人的直调
    });

    it('api.ts 新增受限选人 helper（GET /admin/projects/:id/access/users）且既有 searchUsers 保留', () => {
      expect(apiSrc).toMatch(/export function searchAccessUsers\(projectId: number, q: string\): Promise<AccessUserOption\[\]>/);
      expect(apiSrc).toMatch(/\/admin\/projects\/\$\{projectId\}\/access\/users/);
      expect(apiSrc).toMatch(/export function searchUsers\(q: string\): Promise<UserAdminItem\[\]>/);
    });

    it('列表：同步按钮全员渲染、导入保持 isAdmin（防回退到整组 isAdmin 包裹）', () => {
      expect(listSrc).toMatch(/<el-button v-if="isAdmin" size="small" @click="trigger\(row, 'import'\)">导入<\/el-button>/);
      expect(listSrc).not.toMatch(/<template v-if="isAdmin">/);
    });
  });
  ```

- [x] **Step 2: 跑 wiring spec**

  Run: `pnpm vitest run apps/web/src/views/project-entry-wiring.spec.ts`
  Expected: PASS（新增 5 条 + 既有全部）。

- [x] **Step 3: Commit**（task 4.1 交付提交：8e0639e）

  ```bash
  git add apps/web/src/views/project-entry-wiring.spec.ts
  git commit -m "test(web): delegation 接线 pin（canManage 四处/受限选人 helper/列表按钮拆分）

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** wiring spec 全绿；pin 覆盖 tasks.md 4.1 的「五处接线点 + 新判定 + api helper + 列表按钮拆分」。

---

### Task 4.2: 全量验证（单测 + 构建 + 集成 + HTTP 三账号走查）

**Files:**
- 无代码改动（验证任务）；走查证据按 Comet Verify 阶段惯例记录（不新建散文件，由主会话/verify 阶段决定落点）。

**Interfaces:**
- Consumes: 前 9 个任务的全部交付物。
- Produces: 验证证据（命令输出 + 走查矩阵结果）。

- [x] **Step 1: 全量单测**

  Run: `pnpm test:unit`（仓库根）
  Expected: 全绿（含新增 projects-delegation / users.picker / access.service 扩展 / wiring 扩展）。

- [x] **Step 2: web 构建（模板类型唯一防线）**

  Run: `pnpm --filter @kb/web build`
  Expected: vue-tsc 0 错误 + vite build 成功。

- [x] **Step 3: 全量集成**

  Run: `pnpm dev:pg` 确认 PG/Redis 起着 → `pnpm test:int`
  Expected: 全绿——重点确认被本 change 改写行为的三处既有面（auth-matrix delegation、projects-config「user PATCH→404 同形」、project-access-admin「名单外 404 同形」+ A 自管场景）与其余 int spec 无连锁反应。

- [x] **Step 4: HTTP 级三账号走查矩阵**（Design Doc §7.4）

  环境准备：
  ```bash
  pnpm dev:pg && pnpm migrate && pnpm dev:api   # 不启 worker：sync 入队即止，job 挂起无害
  ```
  走查对象：**admin 先建一次性测试项目**（`POST /admin/projects`，`svnUrl` 用 `file:///nonexistent-dlg`，结束后 `DELETE`——绝不拿 fgv100 做破坏面，products/ 只读原则不破：不入队就不会 checkout）。三个账号：admin / 名单内用户（把该用户 `PUT` 进测试项目名单）/ 名单外用户。

  登录取 cookie 后逐格执行矩阵（curl 示例，`$C_*` 为各账号 cookie）：
  ```bash
  curl -s -X POST http://127.0.0.1:$KB_API_PORT/auth/login -H 'Content-Type: application/json' \
       -d '{"username":"<u>","password":"<p>"}' -c cookie.txt
  curl -s -X POST http://127.0.0.1:$KB_API_PORT/admin/projects/$PID/sync -b cookie.txt   # 期望见下表
  ```

  | 端点 | admin | 名单内（项目管理员） | 名单外 |
  |---|---|---|---|
  | POST `:id/sync` | 202 `{jobId}` | 202 `{jobId}` | 404 `{statusCode:404,message:"项目不存在"}` |
  | POST `:id/reindex` | 202 | 202 | 404 同形 |
  | GET `:id/events` | 200 | 200 | 404 同形 |
  | POST `:id/import` | 202 | **403** `{statusCode:403,message:"需要管理员权限"}` | **403 同码同文案** |
  | PATCH `:id` `{watchIntervalSec:5}` | 200 回显 10 | 200 回显 10 | 404 同形 |
  | PATCH `:id` `{name:"x"}` | 200 | **403** 零落库（改前后各 SELECT 一次 name 确认） | 404 同形 |
  | GET `:id/access` | 200 | 200 | 404 同形 |
  | PUT `:id/access` | 200 | 200（随后查 sync_events 最新 `project-access` 行 detail.actor.role='user'） | 404 同形且名单未变 |
  | GET `:id/access/users?q=` | 200 | 200，行只有 id/username 键 | 404 同形 |

  额外逐字校验：名单外用户的三类 404 响应体与「真不存在项目 id（如 99999999）」的响应体完全一致（保存两份 body 做 diff）。
  收尾：admin 删除测试项目；`redis-cli` 可选清理挂起 job（`redis-cli --scan --pattern 'bull:svn-sync:*'`）。

- [x] **Step 5: Commit**（无代码改动则跳过；若走查暴露修复，修复随对应任务重走 TDD 后单独提交）

**完成判据：** 三命令全绿；走查矩阵逐格符合上表；404 同形 diff 为空；审计 actor 可见。

---

### Task 4.3: 文档权限口径更新

**Files:**
- Modify: `docs/kb-platform/project-access-guide.md`

**Interfaces:**
- Consumes: 2.x/3.x 交付的最终行为。
- Produces: 面向管理员与项目管理员的使用说明（zh-CN）。

- [x] **Step 1: 更新文档**——按节改动：

  1a. 文件头「对应实现/入口」段：实现清单补 `apps/api/src/sync/sync.controller.ts`（管理面委托挂载）与受限选人端点；入口描述改为「项目详情页右侧『项目资料』→『可访问用户』（admin 与项目管理员可见可操作）」；对应能力补 `kb-admin-management`（change `project-admin-delegation`）。

  1b. 第一节「语义」规则 4 改写为：
  > **管理员恒可见全部项目；管理面按项目委托**：admin 行为不变；此外**项目名单内的普通用户即该项目的项目管理员**——可触发同步/重建索引、查看同步历史、修改 9 个项目级配置字段、维护该项目名单与选人。基础设施字段（名称/SVN 地址/凭据/hook token）、项目创建/删除/导入仍仅 admin；名单外用户对这些管理动作得到与「项目不存在」一致的 404（防枚举纪律延伸到管理面）。

  1c. 第二节「操作路径」：把「仅 admin 可见可操作」的措辞全部改为「admin 与项目管理员」；选人说明改为「搜索走字段收敛的受限选人（只回 id/用户名）」。

  1d. 第三节「API」：开头权限描述改为「GET/PUT 挂方法级 `@Roles('admin','user')` + `ProjectAccessGuard`（名单外 404 同形；未登录 401 由会话守卫兜）」；代码块后补三段：
  ```
  # 受限选人（admin 与项目管理员）：只回 {id, username}，LIMIT 50，q 模糊匹配用户名
  GET /admin/projects/:id/access/users?q=<关键词>

  # 同步/重建/历史（admin 与项目管理员；名单外 404「项目不存在」同形）
  POST /admin/projects/:id/sync | /reindex   → 202 {jobId}
  GET  /admin/projects/:id/events            → 200 [SyncEvent…]
  POST /admin/projects/:id/import            → 仅 admin（user 一律 403「需要管理员权限」）

  # PATCH 字段分级：9 个配置字段对项目管理员开放（钳位/合并语义与 admin 一致）；
  # name/svnUrl/credentials/hookToken 仅 admin——项目管理员提交含任一基础设施字段的
  # 请求被整体拒绝（403，零部分落库）。新增管理字段默认按基础设施字段处理。
  ```

  1e. 文末追加一节「项目管理员开放面速查」：一张「开放 / 仅 admin」两列表格（开放：sync、reindex、events、9 配置字段、名单读写、受限选人；仅 admin：import、创建/删除、name/svnUrl/credentials/hookToken、review-routes、全局用户管理），并注明「多人评审全票通过语义、review-routes 管理 UI 属后续独立 change」。

- [x] **Step 2: 校对**

  Run: 通读全文确认无残留「仅 admin 可见可操作」旧口径（`grep -n '仅 admin' docs/kb-platform/project-access-guide.md` 逐条确认是刻意保留的句子，如基础设施字段段）。
  Expected: 口径一致。

- [x] **Step 3: Commit**（task 4.3 交付提交：1320fa9）

  ```bash
  git add docs/kb-platform/project-access-guide.md
  git commit -m "docs(kb-platform): project-access-guide 补项目管理员语义、开放面清单与基础设施字段边界

  Co-Authored-By: Claude Code <noreply@anthropic.com>"
  ```

**完成判据：** 文档五处更新落地；开放面/仅 admin 清单与实现逐条对得上；无旧口径残留。

---

## 计划自检（写计划时已跑过，执行时不必重复）

1. **tasks.md 覆盖**：1.1 守卫判定（机制用例+头注释）→ 1.2 兜底回归（import 钉）→ 2.1 sync 三路由 → 2.2 PATCH 分级 → 2.3 access+审计 actor → 2.4 受限选人 → 3.1 详情页 canManage → 3.2 列表+helper+选人切换 → 4.1 wiring pin → 4.2 全量验证 → 4.3 文档。10 任务全覆盖，顺序一致。
2. **delta spec 场景映射**：kb-admin-management「项目管理员修改配置字段/提交基础设施字段被拒/名单外同形/触发同步/触发导入被拒/同步失败可见（events 开放即满足）」落在 2.1/2.2/4.2；kb-project-access「项目管理员维护名单/移除自己/受限选人/名单外调用/停用保留（既有用例不动）」落在 2.3/2.4。
3. **类型一致性**：`SessionUser` 三处签名一致（projects.service.update / access.service.replace / 控制器 `req.user as SessionUser`）；`UserPickerItem`（api）与 `AccessUserOption`（web 镜像）字段同为 `{id, username}`；`INFRA_FIELDS` 四字段与 DTO 字段名逐一对应。
4. **既有测试的三处行为改写均已入计划**：`project-access-admin.int.spec.ts:103`（403→404 同形）、`projects-config.int.spec.ts:299`（同）、`project-entry-wiring.spec.ts:22`（导入/同步 pin 拆分）。不受影响面已核对：`sync-trigger.int.spec.ts`（打的是 import，仍 403）、`projects-api.int.spec.ts`（create 仍 403）、`users-admin.int.spec.ts`（/admin/users 不动）。
5. **无占位符**：每个代码步骤都有完整代码；每条验证都有命令与期望。
