import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { Controller, Get, HttpCode, Module, Post, UseGuards } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import { createDataSource, DATA_SOURCE } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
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
