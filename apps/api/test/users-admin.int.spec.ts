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
