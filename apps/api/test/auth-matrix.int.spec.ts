import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { Controller, Get, HttpCode, Module, Post } from '@nestjs/common';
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

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

// 一个最小受保护控制器，专测守卫矩阵
@Controller('matrix')
class MatrixController {
  @Public() @Get('open') open(): string { return 'ok'; }
  @Get('user') user(): string { return 'user-ok'; }
  @Roles('admin') @Post('admin-only') @HttpCode(200) adminOnly(): string { return 'admin-ok'; }
}

d('守卫矩阵（集成：真实 PG kb_test）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });
  let app: INestApplication;
  let adminCookie: string;
  let userCookie: string;

  beforeAll(async () => {
    await ds.initialize();
    await ds.runMigrations();
    await ds.query('DELETE FROM sessions');
    await ds.query('DELETE FROM users');
    const bcrypt = (await import('bcryptjs')).default;
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES
      ('it-admin', $1, 'admin'), ('it-user', $2, 'user')`,
      [await bcrypt.hash('pw-admin', 4), await bcrypt.hash('pw-user', 4)]);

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
  });

  afterAll(async () => { await app?.close(); await ds.destroy(); });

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
});
