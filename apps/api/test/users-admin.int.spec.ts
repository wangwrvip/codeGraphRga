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
});
