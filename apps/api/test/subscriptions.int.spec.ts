import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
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
 * 订阅与用户通知偏好 API（集成）：真实 PG(kb_test) + 真实 Nest 应用（全局 SessionsGuard/RolesGuard 生效）。
 *
 * 安全面是本用例的重点：用户 id 一律取自 session、他人资源 404（不泄露存在性）、
 * 非法 pattern/kind 400、偏好只回掩码。
 */
d('订阅与通知偏好 API（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let u1Cookie: string;
  let u2Cookie: string;
  let u1Id: number;
  let u2Id: number;
  let pid: number;

  const get = (p: string, c: string) => request(app.getHttpServer()).get(p).set('Cookie', c);
  const post = (p: string, body: unknown, c: string) =>
    request(app.getHttpServer()).post(p).set('Cookie', c).send(body as object);
  const put = (p: string, body: unknown, c: string) =>
    request(app.getHttpServer()).put(p).set('Cookie', c).send(body as object);
  const del = (p: string, c: string) => request(app.getHttpServer()).delete(p).set('Cookie', c);

  /** 建一条订阅（走接口），返回 id */
  const addSub = async (c: string, body: unknown): Promise<number> => {
    const r = await post('/subscriptions', body, c);
    expect(r.status).toBe(201);
    return (r.body as { id: number }).id;
  };

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-sub-u1', $1, 'user'), ('it-sub-u2', $2, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'user'`,
      [await bcrypt.hash('pw-1', 4), await bcrypt.hash('pw-2', 4)],
    );
    u1Id = (await ds.query(`SELECT id FROM users WHERE username='it-sub-u1'`))[0].id;
    u2Id = (await ds.query(`SELECT id FROM users WHERE username='it-sub-u2'`))[0].id;
    // 注意：本 change 的迁移把 projects 的唯一约束改成了 (product_id, slug)，
    // 故这里只能写不带目标的 ON CONFLICT DO NOTHING（全仓其它集成用例同款）。
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-sub-p', '订阅集成产品') ON CONFLICT DO NOTHING`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-sub-proj', '订阅主项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-sub-p'
       ON CONFLICT DO NOTHING`,
    );
    pid = (await ds.query(`SELECT id FROM projects WHERE slug='it-sub-proj'`))[0].id;
    // group-project-access：POST /subscriptions（body projectId）要求项目可见——把两个 user 加进名单
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username IN ('it-sub-u1', 'it-sub-u2') ON CONFLICT DO NOTHING`,
      [pid],
    );

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(
      session({
        name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
        store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
        cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
      }),
    );
    await app.init();

    const login = async (u: string, p: string) =>
      (await request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p })).headers['set-cookie'][0].split(';')[0];
    u1Cookie = await login('it-sub-u1', 'pw-1');
    u2Cookie = await login('it-sub-u2', 'pw-2');
  }, 120_000);

  afterAll(async () => {
    if (ds) {
      await ds.query(`DELETE FROM subscriptions WHERE user_id = ANY($1)`, [[u1Id, u2Id]]).catch(() => undefined);
      await ds.query(`DELETE FROM user_notify_prefs WHERE user_id = ANY($1)`, [[u1Id, u2Id]]).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username IN ('it-sub-u1','it-sub-u2')`).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug='it-sub-proj'`).catch(() => undefined);
      await ds.query(`DELETE FROM products WHERE slug='it-sub-p'`).catch(() => undefined);
    }
    await app?.close();
    await ds?.destroy();
  });

  it('用例 7：未登录 → 401；普通 user 可读写自己的订阅与偏好（不加 @Roles = 登录可读）', async () => {
    expect((await request(app.getHttpServer()).get('/subscriptions')).status).toBe(401);
    expect((await request(app.getHttpServer()).get('/me/notify-prefs')).status).toBe(401);
    expect((await request(app.getHttpServer()).post('/subscriptions').send({ projectId: pid })).status).toBe(401);

    expect((await get('/subscriptions', u1Cookie)).status).toBe(200);
    expect((await get('/me/notify-prefs', u1Cookie)).status).toBe(200);
  });

  it('用例 1：POST /subscriptions 后 GET 返回该条，含 productSlug/projectSlug/projectName', async () => {
    const id = await addSub(u1Cookie, { projectId: pid, pathPattern: 'app/video/**' });

    const r = await get('/subscriptions', u1Cookie);
    expect(r.status).toBe(200);
    const mine = (r.body as Array<{ id: number }>).filter((s) => s.id === id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toEqual({
      id,
      projectId: pid,
      productSlug: 'it-sub-p',
      projectSlug: 'it-sub-proj',
      projectName: '订阅主项目',
      pathPattern: 'app/video/**',
    });
  });

  it('pathPattern 省略 → 存空串（= 订阅整个项目）', async () => {
    const id = await addSub(u1Cookie, { projectId: pid });
    const r = await get('/subscriptions', u1Cookie);
    expect((r.body as Array<{ id: number; pathPattern: string }>).find((s) => s.id === id)?.pathPattern).toBe('');
  });

  it('用例 2：pathPattern 非法（含 [ ）→ 400 中文错误，且不落库', async () => {
    const before = (await get('/subscriptions', u1Cookie)).body.length;
    const r = await post('/subscriptions', { projectId: pid, pathPattern: 'app/[x]/y.c' }, u1Cookie);

    expect(r.status).toBe(400);
    expect(String(r.body.message)).toMatch(/pattern/);
    expect(String(r.body.message)).toMatch(/非法|不支持/);
    expect((await get('/subscriptions', u1Cookie)).body.length).toBe(before);
  });

  it('N-4：深回溯 pattern（10 组双星斜杠）→ 400 且不落库 —— 长度限制拦不住它，是可用性防线', async () => {
    // 实测（packages/shared/dist/glob.js）：10 组时单次 matchPath 50s+；而通知/评审 worker 都是
    // concurrency: 1，本端点又对任何登录用户开放 ⇒ 低权用户一个人就能冻结所有人的通知与评审路由。
    const before = (await get('/subscriptions', u1Cookie)).body.length;
    const attack = '**/'.repeat(10) + 'x.c';
    expect(attack.length).toBeLessThanOrEqual(512); // 512 长度上限对它无效，故必须单独卡组数

    const r = await post('/subscriptions', { projectId: pid, pathPattern: attack }, u1Cookie);

    expect(r.status).toBe(400);
    expect(String(r.body.message)).toMatch(/pattern/);
    expect((await get('/subscriptions', u1Cookie)).body.length).toBe(before);
  });

  it('M-1：语义反转/永哑的 pattern（/ 、./app/** 、../app）→ 400 且不落库', async () => {
    const before = (await get('/subscriptions', u1Cookie)).body.length;
    for (const bad of ['/', './app/**', '../app']) {
      const r = await post('/subscriptions', { projectId: pid, pathPattern: bad }, u1Cookie);
      // '/' 归一成空串 = 整项目订阅（订阅面反转成最大）；'.'/'..' 段按字面量进正则，永不命中
      expect(r.status, `pathPattern=${bad} 应被拒`).toBe(400);
    }
    expect((await get('/subscriptions', u1Cookie)).body.length).toBe(before);
  });

  it('用例 4：同一用户同项目同 pattern 重复 POST → 409（唯一约束）', async () => {
    await addSub(u1Cookie, { projectId: pid, pathPattern: 'dup/**' });
    const again = await post('/subscriptions', { projectId: pid, pathPattern: 'dup/**' }, u1Cookie);

    expect(again.status).toBe(409);
    expect(String(again.body.message)).toMatch(/已订阅|重复/);
  });

  it('用例 3：DELETE 他人订阅 → 404（不泄露存在性）；本人删除 → 204', async () => {
    const otherId = await addSub(u2Cookie, { projectId: pid, pathPattern: 'app/audio/**' });

    const denied = await del(`/subscriptions/${otherId}`, u1Cookie);
    expect(denied.status).toBe(404);
    // 越权删除没有真的删掉：u2 仍能看到
    expect((await get('/subscriptions', u2Cookie)).body.some((s: { id: number }) => s.id === otherId)).toBe(true);

    const ownId = await addSub(u1Cookie, { projectId: pid, pathPattern: 'app/gone/**' });
    expect((await del(`/subscriptions/${ownId}`, u1Cookie)).status).toBe(204);
    expect((await get('/subscriptions', u1Cookie)).body.some((s: { id: number }) => s.id === ownId)).toBe(false);
    // 删不存在的 → 同样 404
    expect((await del(`/subscriptions/${ownId}`, u1Cookie)).status).toBe(404);
  });

  it('用例 8：body 里的 userId 不生效——写入的仍是 session 用户', async () => {
    const id = await addSub(u1Cookie, { projectId: pid, pathPattern: 'spoof/**', userId: u2Id });

    const rows = await ds.query(`SELECT user_id FROM subscriptions WHERE id=$1`, [id]);
    expect(rows[0].user_id).toBe(u1Id);
    // u2 的列表里不出现这条（越权写入未发生）
    expect((await get('/subscriptions', u2Cookie)).body.some((s: { id: number }) => s.id === id)).toBe(false);
  });

  it('用例 5：PUT /me/notify-prefs/wecom → 返回 maskedAddress；GET 只含掩码相关字段、不含 secret', async () => {
    const r = await put('/me/notify-prefs/wecom', { address: 'zhangsan' }, u1Cookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ kind: 'wecom', maskedAddress: 'zh***an' });
    // 响应里不得出现完整地址以外的任何字段（更不得出现凭据）
    expect(Object.keys(r.body as object).sort()).toEqual(['kind', 'maskedAddress']);

    const mail = await put('/me/notify-prefs/email', { address: 'a@b.c' }, u1Cookie);
    expect(mail.status).toBe(200);
    expect(mail.body).toEqual({ kind: 'email', maskedAddress: 'a***@b.c' });

    const list = await get('/me/notify-prefs', u1Cookie);
    expect(list.status).toBe(200);
    expect(list.body).toEqual([
      { kind: 'email', address: 'a@b.c', maskedAddress: 'a***@b.c' },
      { kind: 'wecom', address: 'zhangsan', maskedAddress: 'zh***an' },
    ]);
    const raw = JSON.stringify(list.body);
    for (const forbidden of ['secret', 'config_enc', 'config_iv', 'config_tag', 'password']) {
      expect(raw).not.toContain(forbidden);
    }
    // 换地址是 UPSERT（不是新增第二条）
    await put('/me/notify-prefs/wecom', { address: 'lisi' }, u1Cookie);
    expect((await get('/me/notify-prefs', u1Cookie)).body).toHaveLength(2);
  });

  it('用例 6：PUT 非法 kind → 400 中文错误；缺地址/超长地址 → 400', async () => {
    const bad = await put('/me/notify-prefs/telegram', { address: 'x' }, u1Cookie);
    expect(bad.status).toBe(400);
    expect(String(bad.body.message)).toContain('通知渠道');

    expect((await put('/me/notify-prefs/wecom', {}, u1Cookie)).status).toBe(400);
    expect((await put('/me/notify-prefs/wecom', { address: '   ' }, u1Cookie)).status).toBe(400);
    expect((await put('/me/notify-prefs/wecom', { address: 'x'.repeat(300) }, u1Cookie)).status).toBe(400);
  });

  it('DELETE /me/notify-prefs/:kind → 204 且幂等（删不存在的也 204）', async () => {
    await put('/me/notify-prefs/dingtalk', { address: '13800000000' }, u1Cookie);
    expect((await del('/me/notify-prefs/dingtalk', u1Cookie)).status).toBe(204);
    expect((await del('/me/notify-prefs/dingtalk', u1Cookie)).status).toBe(204);
    expect((await get('/me/notify-prefs', u1Cookie)).body.some((p: { kind: string }) => p.kind === 'dingtalk')).toBe(false);
  });

  it('偏好只属于自己：u2 的列表里看不到 u1 的地址', async () => {
    await put('/me/notify-prefs/wecom', { address: 'u1-only' }, u1Cookie);
    expect((await get('/me/notify-prefs', u2Cookie)).body).toEqual([]);
  });
});
