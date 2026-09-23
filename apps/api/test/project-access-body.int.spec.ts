import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { SESSION_TTL_MS } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 前缀 it-pab-：afterAll 按前缀清理（清单/评审/会话/订阅行随用户/项目级联删） */
d('reviews / qa-sessions / subscriptions 项目可见性断言与过滤（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let user1Cookie: string; // 在名单
  let user2Cookie: string; // 不在名单
  let pid: number;
  let reviewId: number;
  let u1SessionId: number;
  let u2SessionId: number;

  const req = () => request(app.getHttpServer());
  const login = async (u: string, p: string): Promise<string> =>
    (await req().post('/auth/login').send({ username: u, password: p })).headers['set-cookie'][0].split(';')[0];

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const { loadPlatformConfig } = await import('@kb/shared');
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const bcryptMod = (await import('bcryptjs')).default;
    const hash = await bcryptMod.hash('pw-pab', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-pab-admin', $1, 'admin'), ('it-pab-u1', $1, 'user'), ('it-pab-u2', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash],
    );
    const ids = (await ds.query(
      `SELECT id, username FROM users WHERE username IN ('it-pab-admin','it-pab-u1','it-pab-u2')`,
    )) as Array<{ id: number; username: string }>;
    const idOf = (u: string) => Number(ids.find((r) => r.username === u)!.id);

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-pab-p', '断言过滤产品') ON CONFLICT DO NOTHING`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-pab-proj', '断言过滤项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-pab-p'
       ON CONFLICT DO NOTHING`,
    );
    const projs = (await ds.query(
      `SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='it-pab-p' AND p.slug='it-pab-proj'`,
    )) as Array<{ id: number }>;
    pid = Number(projs[0].id);
    // 名单只给 u1
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [pid, idOf('it-pab-u1')],
    );

    // 评审行（assignee 为空：transition 的「指派人 or admin」判定之后置，本项目可见性断言在其前）
    const rev = (await ds.query(
      `INSERT INTO reviews (project_id, revision, status, assignee_ids) VALUES ($1, 1, 'pending', '{}') RETURNING id`,
      [pid],
    )) as Array<{ id: number }>;
    reviewId = Number(rev[0].id);

    // qa 会话：u1 一条（名单内正常面），u2 一条（本人会话但项目不可见）
    const s1 = (await ds.query(
      `INSERT INTO qa_sessions (user_id, project_id, title) VALUES ($1, $2, 'x') RETURNING id`,
      [idOf('it-pab-u1'), pid],
    )) as Array<{ id: number }>;
    u1SessionId = Number(s1[0].id);
    const s2 = (await ds.query(
      `INSERT INTO qa_sessions (user_id, project_id, title) VALUES ($1, $2, 'x') RETURNING id`,
      [idOf('it-pab-u2'), pid],
    )) as Array<{ id: number }>;
    u2SessionId = Number(s2[0].id);

    // u1 的一条订阅
    await ds.query(
      `INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1, $2, '')`,
      [idOf('it-pab-u1'), pid],
    );

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new (await import('@nestjs/common')).ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
      cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    adminCookie = await login('it-pab-admin', 'pw-pab');
    user1Cookie = await login('it-pab-u1', 'pw-pab');
    user2Cookie = await login('it-pab-u2', 'pw-pab');
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM users WHERE username IN ('it-pab-admin','it-pab-u1','it-pab-u2')`).catch(() => undefined);
    await ds?.query(
      `DELETE FROM projects p USING products pr WHERE p.product_id=pr.id AND pr.slug='it-pab-p'`,
    ).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-pab-p'`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('GET /reviews：u2 不见该项目的评审（total 0）；u1 可见；admin 可见', async () => {
    const r2 = await req().get('/reviews').set('Cookie', user2Cookie);
    expect(r2.status).toBe(200);
    expect((r2.body as { total: number }).total).toBe(0);
    const r1 = await req().get('/reviews').set('Cookie', user1Cookie);
    expect((r1.body as { items: Array<{ id: number }> }).items.some((x) => x.id === reviewId)).toBe(true);
    const ra = await req().get('/reviews').set('Cookie', adminCookie);
    expect((ra.body as { items: Array<{ id: number }> }).items.some((x) => x.id === reviewId)).toBe(true);
  });

  it('GET /reviews?projectId=<pid>：u2 显式点名不可见项目 → 仍 0 行（不是 404，列表是过滤语义）', async () => {
    const r = await req().get(`/reviews?projectId=${pid}`).set('Cookie', user2Cookie);
    expect(r.status).toBe(200);
    expect((r.body as { total: number }).total).toBe(0);
  });

  it.each([
    ['get', (rid: number) => `/reviews/${rid}`],
    ['get', (rid: number) => `/reviews/${rid}/comments`],
    ['get', (rid: number) => `/reviews/${rid}/diff`],
    ['get', (rid: number) => `/reviews/${rid}/files`],
  ] as const)('reviews/:id 族 %s：u2 → 404 同形「项目不存在」；u1 → 不是该 404', async (method, mkPath) => {
    const path = mkPath(reviewId);
    const r2 = await req()[method](path).set('Cookie', user2Cookie);
    expect(r2.status).toBe(404);
    expect(r2.body).toMatchObject({ message: '项目不存在' });
    const r1 = await req()[method](path).set('Cookie', user1Cookie);
    expect(!(r1.status === 404 && r1.body?.message === '项目不存在')).toBe(true);
  });

  it('GET /reviews/:id/file-diff：u2 → 404 同形', async () => {
    const r = await req().get(`/reviews/${reviewId}/file-diff?path=app/x.ts`).set('Cookie', user2Cookie);
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ message: '项目不存在' });
  });

  it('POST /reviews/:id/ai-review：u2 → 404 同形（可见性断言先于 admin 角色判定）', async () => {
    const r = await req().post(`/reviews/${reviewId}/ai-review`).set('Cookie', user2Cookie).send({ engine: 'llm-rag' });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ message: '项目不存在' });
  });

  it('POST /reviews/:id/transition：u2 → 404 同形（且评审状态不变）', async () => {
    const r = await req().post(`/reviews/${reviewId}/transition`).set('Cookie', user2Cookie).send({ to: 'reviewing' });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ message: '项目不存在' });
    const row = (await ds.query(`SELECT status FROM reviews WHERE id=$1`, [reviewId])) as Array<{ status: string }>;
    expect(row[0].status).toBe('pending');
  });

  it('POST /reviews/:id/comments：u2 → 404 同形', async () => {
    const r = await req().post(`/reviews/${reviewId}/comments`).set('Cookie', user2Cookie).send({ body: 'x' });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ message: '项目不存在' });
  });

  it('qa/sessions：u1 列表只含自己可见项目的会话；u2 列表空', async () => {
    const r1 = await req().get('/qa/sessions').set('Cookie', user1Cookie);
    expect(r1.status).toBe(200);
    expect((r1.body as Array<{ id: number }>).some((s) => s.id === u1SessionId)).toBe(true);
    const r2 = await req().get('/qa/sessions').set('Cookie', user2Cookie);
    expect(r2.status).toBe(200);
    expect(r2.body).toEqual([]);
  });

  it('GET /qa/sessions?projectId=<pid>：u2 → 空数组；u1 → 200', async () => {
    const r2 = await req().get(`/qa/sessions?projectId=${pid}`).set('Cookie', user2Cookie);
    expect(r2.status).toBe(200);
    expect(r2.body).toEqual([]);
    const r1 = await req().get(`/qa/sessions?projectId=${pid}`).set('Cookie', user1Cookie);
    expect(r1.status).toBe(200);
    expect((r1.body as Array<{ id: number }>).some((s) => s.id === u1SessionId)).toBe(true);
  });

  it('POST /qa/sessions（u2 建会话，body projectId 不可见）→ 404 同形；u1 → 201/200 且返回 id', async () => {
    const r2 = await req().post('/qa/sessions').set('Cookie', user2Cookie).send({ projectId: pid });
    expect(r2.status).toBe(404);
    expect(r2.body).toMatchObject({ message: '项目不存在' });
    const r1 = await req().post('/qa/sessions').set('Cookie', user1Cookie).send({ projectId: pid });
    expect([200, 201]).toContain(r1.status);
    expect(typeof (r1.body as { id: number }).id).toBe('number');
  });

  it('GET/DELETE /qa/sessions/:id：本人会话但项目不可见 → 404 同形；名单内正常', async () => {
    const rGet = await req().get(`/qa/sessions/${u2SessionId}`).set('Cookie', user2Cookie);
    expect(rGet.status).toBe(404);
    expect(rGet.body).toMatchObject({ message: '项目不存在' });
    const rDel = await req().delete(`/qa/sessions/${u2SessionId}`).set('Cookie', user2Cookie);
    expect(rDel.status).toBe(404);
    expect(rDel.body).toMatchObject({ message: '项目不存在' });
    const rOk = await req().get(`/qa/sessions/${u1SessionId}`).set('Cookie', user1Cookie);
    expect(rOk.status).toBe(200);
    expect((rOk.body as { session: { id: number } }).session.id).toBe(u1SessionId);
  });

  it('POST /subscriptions（body projectId 不可见）→ 404 同形（不落库）', async () => {
    const r = await req().post('/subscriptions').set('Cookie', user2Cookie).send({ projectId: pid });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ message: '项目不存在' });
    const n = (await ds.query(
      `SELECT count(*)::int AS n FROM subscriptions s JOIN users u ON u.id=s.user_id WHERE u.username='it-pab-u2'`,
    )) as Array<{ n: number }>;
    expect(n[0].n).toBe(0);
  });

  it('GET /subscriptions：u2（不在名单）→ 空；u1 → 含自己的订阅', async () => {
    expect((await req().get('/subscriptions').set('Cookie', user2Cookie)).body).toEqual([]);
    const r1 = await req().get('/subscriptions').set('Cookie', user1Cookie);
    expect((r1.body as Array<{ projectId: number }>).some((s) => s.projectId === pid)).toBe(true);
  });

  it('不存在的项目 → 既有语义 404「项目不存在」（admin/user 一致，防枚举不回归）', async () => {
    const r = await req().post('/subscriptions').set('Cookie', user1Cookie).send({ projectId: 99999999 });
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ message: '项目不存在' });
  });
});
