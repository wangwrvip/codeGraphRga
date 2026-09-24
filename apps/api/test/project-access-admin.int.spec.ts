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

/** 前缀 it-paa-：afterAll 按前缀清理（审计行显式删保险；名单行随用户/项目级联删） */
d('项目可访问用户名单管理 GET/PUT /admin/projects/:id/access（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let userACookie: string;
  let userBCookie: string;
  let pid: number;
  let aId: number;
  let bId: number;
  let cId: number;
  let adminId: number;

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
    const hash = await bcryptMod.hash('pw-paa', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-paa-admin', $1, 'admin'), ('it-paa-a', $1, 'user'), ('it-paa-b', $1, 'user'), ('it-paa-c', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash],
    );
    const ids = (await ds.query(
      `SELECT id, username FROM users WHERE username IN ('it-paa-admin','it-paa-a','it-paa-b','it-paa-c')`,
    )) as Array<{ id: number; username: string }>;
    const idOf = (u: string) => Number(ids.find((r) => r.username === u)!.id);
    adminId = idOf('it-paa-admin');
    aId = idOf('it-paa-a');
    bId = idOf('it-paa-b');
    cId = idOf('it-paa-c');

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-paa-p', '名单管理产品') ON CONFLICT DO NOTHING`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-paa-proj', '名单管理项目', 'file:///nonexistent', 'ready', 'ready'
       FROM products WHERE slug='it-paa-p' ON CONFLICT DO NOTHING`,
    );
    pid = Number(((await ds.query(
      `SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='it-paa-p' AND p.slug='it-paa-proj'`,
    )) as Array<{ id: number }>)[0].id);

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new (await import('@nestjs/common')).ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
      cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    adminCookie = await login('it-paa-admin', 'pw-paa');
    userACookie = await login('it-paa-a', 'pw-paa');
    userBCookie = await login('it-paa-b', 'pw-paa');
    // 不配置 c 的 cookie（本文件用不到；c 只作为名单成员被管理）
  }, 120_000);

  afterAll(async () => {
    if (pid) await ds?.query(`DELETE FROM sync_events WHERE project_id = ${Number(pid)} AND kind='project-access'`).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username LIKE 'it-paa-%'`).catch(() => undefined);
    await ds?.query(
      `DELETE FROM projects p USING products pr WHERE p.product_id=pr.id AND pr.slug='it-paa-p'`,
    ).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-paa-p'`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('未配置名单：GET → 空 users；user 不可见项目（默认封闭基线）', async () => {
    const r = await req().get(`/admin/projects/${pid}/access`).set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ users: [] });
    const list = await req().get('/projects').set('Cookie', userACookie);
    expect((list.body as Array<{ slug: string }>).map((x) => x.slug)).not.toContain('it-paa-proj');
  });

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

  it('PUT {A,C} → GET 回 {A,C}；整体替换为 {A,B} → C 移除 B 新增一次性生效（delta spec「整体替换一次性生效」）', async () => {
    const r1 = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [aId, cId] });
    expect(r1.status).toBe(200);
    expect((r1.body.users as Array<{ userId: number }>).map((u) => u.userId).sort()).toEqual([aId, cId].sort());
    expect((r1.body.users as Array<{ username: string; addedAt: string }>).every((u) => typeof u.addedAt === 'string' && u.addedAt)).toBe(true);

    const r2 = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [aId, bId] });
    expect(r2.status).toBe(200);
    const ids = (r2.body.users as Array<{ userId: number }>).map((u) => u.userId);
    expect(ids).toContain(aId);
    expect(ids).toContain(bId);
    expect(ids).not.toContain(cId);
  });

  it('添加用户即时生效：B 加入后立即可见项目并可直连详情（delta spec「添加用户即时生效」）', async () => {
    // 承上用例 B 已在名单
    const list = await req().get('/projects').set('Cookie', userBCookie);
    expect((list.body as Array<{ slug: string }>).map((x) => x.slug)).toContain('it-paa-proj');
    const detail = await req().get(`/projects/${pid}`).set('Cookie', userBCookie);
    expect(detail.status).toBe(200);
    expect(detail.body.slug).toBe('it-paa-proj');
  });

  it('移除用户即时失效 + 订阅一并清除（delta spec「移除用户即时失效」）', async () => {
    // 前置：给 B 建一条本项目订阅 + 确认 B 可见
    await ds.query(`INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1, $2, '')`, [bId, pid]);
    expect(((await req().get('/projects').set('Cookie', userBCookie)).body as Array<{ slug: string }>).some((x) => x.slug === 'it-paa-proj')).toBe(true);

    const r = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [aId] });
    expect(r.status).toBe(200);
    // 可见性立即失去
    expect(((await req().get('/projects').set('Cookie', userBCookie)).body as Array<{ slug: string }>).some((x) => x.slug === 'it-paa-proj')).toBe(false);
    // 直连项目级接口 404 同形
    const detail = await req().get(`/projects/${pid}`).set('Cookie', userBCookie);
    expect(detail.status).toBe(404);
    expect(detail.body).toMatchObject({ message: '项目不存在' });
    // 订阅行已被级联删除
    const n = await ds.query(`SELECT count(*)::int AS n FROM subscriptions WHERE user_id=$1 AND project_id=$2`, [bId, pid]);
    expect((n[0] as { n: number }).n).toBe(0);
  });

  it('审计行：kind=project-access、detail 白名单只有 id/username（硬约束 1）', async () => {
    const rows = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='project-access' ORDER BY id`,
      [pid],
    ) as Array<{ detail: Record<string, unknown> }>;
    expect(rows.length).toBeGreaterThanOrEqual(3); // {A,C} / {A,B} / {A} 三次 PUT
    const last = rows[rows.length - 1].detail;
    expect(last.action).toBe('set');
    expect(JSON.stringify(last.added)).toBe('[]'); // 最后一次只移除 B
    expect(JSON.stringify(last.removed)).toBe(JSON.stringify([{ id: bId, username: 'it-paa-b' }]));
    // 白名单纪律：整个 detail 序列化后不出现敏感键
    const s = JSON.stringify(rows.flatMap((r) => r.detail));
    for (const key of ['password', 'email', 'hash', 'cred', 'token']) expect(s).not.toContain(key);
  });

  it('停用用户保留名单：停用 → 启用后无需重新添加即恢复访问（delta spec「停用用户保留名单」）', async () => {
    // 名单当前为 {A}
    await ds.query(`UPDATE users SET disabled=true WHERE id=$1`, [aId]);
    await ds.query(`UPDATE users SET disabled=false WHERE id=$1`, [aId]);
    // 重新登录拿新会话（停用期间会话失效）
    const freshCookie = await login('it-paa-a', 'pw-paa');
    const list = await req().get('/projects').set('Cookie', freshCookie);
    expect((list.body as Array<{ slug: string }>).map((x) => x.slug)).toContain('it-paa-proj');
    const g = await req().get(`/admin/projects/${pid}/access`).set('Cookie', adminCookie);
    expect((g.body.users as Array<{ userId: number }>).map((u) => u.userId)).toEqual([aId]); // 名单行未被动过
  });

  it('admin 用户可入名单（冗余行无害）；停用用户可入名单', async () => {
    const r = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [adminId] });
    expect(r.status).toBe(200);
    expect((r.body.users as Array<{ userId: number }>).map((u) => u.userId)).toEqual([adminId]);
  });

  it('校验面：userIds 非数组/含非整数/含重复 → 400 中文；任一 userId 不存在 → 404 指明缺失 id', async () => {
    const put = async (body: unknown) =>
      (await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send(body as object));
    expect((await put({ userIds: 'x' })).status).toBe(400);
    expect((await put({ userIds: [1.5] })).status).toBe(400);
    expect((await put({ userIds: [aId, aId] })).status).toBe(400);
    expect((await put({})).status).toBe(400); // userIds 缺失 = undefined → 非数组
    const miss = await put({ userIds: [aId, 99999999] });
    expect(miss.status).toBe(404);
    expect(miss.body.message).toBe('用户不存在：99999999');
  });

  it('项目不存在 → GET/PUT 均 404「项目不存在」', async () => {
    const g = await req().get('/admin/projects/99999999/access').set('Cookie', adminCookie);
    expect(g.status).toBe(404);
    expect(g.body).toMatchObject({ message: '项目不存在' });
    const p = await req().put('/admin/projects/99999999/access').set('Cookie', adminCookie).send({ userIds: [] });
    expect(p.status).toBe(404);
    expect(p.body).toMatchObject({ message: '项目不存在' });
  });

  it('PUT 空数组 → 清空名单（收紧为仅 admin）', async () => {
    const r = await req().put(`/admin/projects/${pid}/access`).set('Cookie', adminCookie).send({ userIds: [] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ users: [] });
    const n = await ds.query(`SELECT count(*)::int AS n FROM project_user_access WHERE project_id=$1`, [pid]);
    expect((n[0] as { n: number }).n).toBe(0);
  });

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
});
