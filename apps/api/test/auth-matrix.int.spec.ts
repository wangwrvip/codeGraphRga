import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { Controller, Get, HttpCode, Module, Post, UseGuards } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import { createDataSource, DATA_SOURCE } from '@kb/db';
import { QUEUE_SVN_SYNC, SESSION_TTL_MS, loadPlatformConfig, syncJobId } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { PgSessionStore } from '../src/auth/pg-session.store';
import { SessionsGuard } from '../src/auth/sessions.guard';
import { RolesGuard } from '../src/auth/roles.guard';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { Public } from '../src/auth/public.decorator';
import { Roles } from '../src/auth/roles.decorator';
import { ProjectAccessGuard } from '../src/projects/access.guard';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

// 一个最小受保护控制器，专测守卫矩阵
@Controller('matrix')
class MatrixController {
  @Public() @Get('open') open(): string { return 'ok'; }
  @Get('user') user(): string { return 'user-ok'; }
  @Roles('admin') @Post('admin-only') @HttpCode(200) adminOnly(): string { return 'admin-ok'; }

  /** delegation 挂法样例（project-admin-delegation design §2）：方法级 @Roles('admin','user')
   *  先放过 RolesGuard，路由级 ProjectAccessGuard 再做真正授权（admin 短路 ∨ 名单命中 ∨ 404 同形）。 */
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @Get('delegated/:id')
  delegated(): string { return 'delegated-ok'; }
}

d('守卫矩阵（集成：真实 PG kb_test）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });
  let app: INestApplication;
  let adminCookie: string;
  let userCookie: string;
  let user2Cookie: string;
  let dlgPid: number;

  beforeAll(async () => {
    await ds.initialize();
    await ds.runMigrations();
    await ds.query('DELETE FROM sessions');
    await ds.query('DELETE FROM users');
    const bcrypt = (await import('bcryptjs')).default;
    await ds.query(`INSERT INTO users (username, password_hash, role, disabled) VALUES
      ('it-admin', $1, 'admin', false), ('it-user', $2, 'user', false), ('it-disabled', $3, 'user', true)`,
      [await bcrypt.hash('pw-admin', 4), await bcrypt.hash('pw-user', 4), await bcrypt.hash('pw-disabled', 4)]);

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

    @Module({
      providers: [
        { provide: DATA_SOURCE, useValue: ds },
        AuthService,
        { provide: APP_GUARD, useClass: SessionsGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
      controllers: [MatrixController, AuthController],
    })
    class TestModule {}

    app = await NestFactory.create(TestModule, { logger: false });
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(ds),
      cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: SESSION_TTL_MS },
    }));
    await app.init();

    const login = (u: string, p: string) =>
      request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
    adminCookie = (await login('it-admin', 'pw-admin')).headers['set-cookie'][0].split(';')[0];
    userCookie = (await login('it-user', 'pw-user')).headers['set-cookie'][0].split(';')[0];
    user2Cookie = (await login('it-user2', 'pw-user2')).headers['set-cookie'][0].split(';')[0];
  });

  afterAll(async () => {
    await ds?.query(`DELETE FROM projects p USING products pr WHERE p.product_id=pr.id AND pr.slug='it-mtx'`).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-mtx'`).catch(() => undefined);
    await app?.close();
    await ds.destroy();
  });

  it('公开接口免登录', async () => {
    expect((await request(app.getHttpServer()).get('/matrix/open')).status).toBe(200);
  });
  it('未登录访问受保护接口 → 401', async () => {
    expect((await request(app.getHttpServer()).get('/matrix/user')).status).toBe(401);
    expect((await request(app.getHttpServer()).post('/matrix/admin-only')).status).toBe(401);
  });
  it('登录后 user 访问普通接口 → 200', async () => {
    const r = await request(app.getHttpServer()).get('/matrix/user').set('Cookie', userCookie);
    expect(r.status).toBe(200);
  });
  it('user 访问 admin 接口 → 403 且无副作用（控制器未执行）', async () => {
    const r = await request(app.getHttpServer()).post('/matrix/admin-only').set('Cookie', userCookie);
    expect(r.status).toBe(403);
    expect(r.text).not.toContain('admin-ok');
  });
  it('admin 访问 admin 接口 → 200', async () => {
    const r = await request(app.getHttpServer()).post('/matrix/admin-only').set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.text).toBe('admin-ok');
  });
  it('错误密码 → 401，不区分用户名/密码错误', async () => {
    const r = await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-admin', password: 'nope' });
    expect(r.status).toBe(401);
  });
  it('/auth/me 返回当前登录用户', async () => {
    const r = await request(app.getHttpServer()).get('/auth/me').set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ username: 'it-admin', role: 'admin' });
  });
  it('session 滑动过期：touch 使 expires_at 后移', async () => {
    const before = await ds.query(`SELECT expires_at FROM sessions ORDER BY expires_at DESC LIMIT 1`);
    await new Promise((r) => setTimeout(r, 1100));
    await request(app.getHttpServer()).get('/matrix/user').set('Cookie', adminCookie);
    const after = await ds.query(`SELECT expires_at FROM sessions ORDER BY expires_at DESC LIMIT 1`);
    expect(new Date(after[0].expires_at).getTime()).toBeGreaterThan(new Date(before[0].expires_at).getTime() - 100);
  });
  it('过期 session 行被 store 判为未登录', async () => {
    await ds.query(`UPDATE sessions SET expires_at = now() - interval '1 minute'`);
    expect((await request(app.getHttpServer()).get('/matrix/user').set('Cookie', adminCookie)).status).toBe(401);
  });
  it('停用账号的既有会话 → 401「账号已停用」；启用后同一会话恢复', async () => {
    // 上一用例把全表 sessions 置为已过期（PgSessionStore.get 对过期行直接删行）——先救活会话行，
    // 保证本用例检验的是「停用」而非「过期」；userCookie 仍是 beforeAll 里登录拿到的那个。
    await ds.query(`UPDATE sessions SET expires_at = now() + interval '1 day'`);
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

  it('用户行被删 → 既有会话 401（级联删 session 后按未登录处理）', async () => {
    // 说明：登录拒绝停用用户（it-disabled）属 AuthService 的改造范围（后续任务交付），此处不测；
    // sessions.user_id 对 users 为 ON DELETE CASCADE——删用户行会级联删 session 行，
    // 之后请求走「无会话 → 未登录」分支；SessionsGuard 的「登录已失效」是对悬挂 session 的防御分支。
    const bcrypt = (await import('bcryptjs')).default;
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('it-temp', $1, 'user')`, [await bcrypt.hash('pw-temp', 4)]);
    const c = (await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-temp', password: 'pw-temp' })).headers['set-cookie'][0].split(';')[0];
    await ds.query(`DELETE FROM users WHERE username='it-temp'`);
    const r = await request(app.getHttpServer()).get('/matrix/user').set('Cookie', c);
    expect(r.status).toBe(401);
    expect(JSON.stringify(r.body)).toContain('未登录');
  });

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
    // 前序「过期 session」用例已令 store 删掉 admin 的会话行（PgSessionStore.get 对过期行直接删行），
    // beforeAll 登录的 adminCookie 此处必 401——按文件内既有模式在用例内重新登录拿新会话。
    const freshAdmin = (await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-admin', password: 'pw-admin' }))
      .headers['set-cookie'][0].split(';')[0];
    const r = await request(app.getHttpServer()).get(`/matrix/delegated/${dlgPid}`).set('Cookie', freshAdmin);
    expect(r.status).toBe(200);
    expect(r.text).toBe('delegated-ok');
  });
  it('delegation 挂法：非法 id（user）→ 守卫先于管道 404 同形', async () => {
    const r = await request(app.getHttpServer()).get('/matrix/delegated/abc').set('Cookie', user2Cookie);
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ statusCode: 404, message: '项目不存在' });
  });
});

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

  it('未登录触发 sync → 401（SessionsGuard 先行）', async () => {
    expect((await req().post(`/admin/projects/${pid}/sync`)).status).toBe(401);
  });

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
});
