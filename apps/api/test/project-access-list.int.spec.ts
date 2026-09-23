import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { SESSION_TTL_MS } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 前缀 it-pal-：afterAll 按前缀清理（名单行随用户/项目级联删） */
d('GET /projects 按请求者过滤（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let user1Cookie: string; // 在名单
  let user2Cookie: string; // 不在名单
  let pidVisible: number;
  let pidHidden: number;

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
    const hash = await bcryptMod.hash('pw-pal', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-pal-admin', $1, 'admin'), ('it-pal-u1', $1, 'user'), ('it-pal-u2', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash],
    );
    const ids = (await ds.query(
      `SELECT id, username FROM users WHERE username IN ('it-pal-admin','it-pal-u1','it-pal-u2')`,
    )) as Array<{ id: number; username: string }>;
    const idOf = (u: string) => Number(ids.find((r) => r.username === u)!.id);

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-pal-p', '列表过滤产品') ON CONFLICT DO NOTHING`);
    for (const slug of ['it-pal-vis', 'it-pal-hid']) {
      await ds.query(
        `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
         SELECT id, $1::text, '列表过滤项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-pal-p'
         ON CONFLICT DO NOTHING`,
        [slug],
      );
    }
    const projs = (await ds.query(
      `SELECT p.id, p.slug FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='it-pal-p' AND p.slug IN ('it-pal-vis','it-pal-hid')`,
    )) as Array<{ id: number; slug: string }>;
    pidVisible = Number(projs.find((r) => r.slug === 'it-pal-vis')!.id);
    pidHidden = Number(projs.find((r) => r.slug === 'it-pal-hid')!.id);
    // 只把 u1 加进 vis 项目的名单（u2、hid 项目零配置 → 默认封闭）
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [pidVisible, idOf('it-pal-u1')],
    );

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new (await import('@nestjs/common')).ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
      cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    adminCookie = await login('it-pal-admin', 'pw-pal');
    user1Cookie = await login('it-pal-u1', 'pw-pal');
    user2Cookie = await login('it-pal-u2', 'pw-pal');
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM users WHERE username IN ('it-pal-admin','it-pal-u1','it-pal-u2')`).catch(() => undefined);
    await ds?.query(
      `DELETE FROM projects p USING products pr WHERE p.product_id=pr.id AND pr.slug='it-pal-p'`,
    ).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-pal-p'`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  const slugs = (r: ReturnType<typeof request>) => (r.body as Array<{ slug: string }>).map((x) => x.slug);

  it('未配置名单/不在名单的 user：两个项目都不可见（空列表，delta spec「未配置名单的项目对 user 不可见」）', async () => {
    const r = await req().get('/projects').set('Cookie', user2Cookie);
    expect(r.status).toBe(200);
    expect(slugs(r)).toEqual([]);
  });

  it('名单成员：只见名单命中项目，不见未配置项目（delta spec「名单成员列表过滤」）', async () => {
    const r = await req().get('/projects').set('Cookie', user1Cookie);
    expect(r.status).toBe(200);
    expect(slugs(r)).toEqual(['it-pal-vis']);
  });

  it('admin 恒全量（delta spec「admin 不受限」）；/admin/projects 同样全量', async () => {
    const r = await req().get('/projects').set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(slugs(r)).toContain('it-pal-vis');
    expect(slugs(r)).toContain('it-pal-hid');
    const r2 = await req().get('/admin/projects').set('Cookie', adminCookie);
    expect(r2.status).toBe(200);
    expect(slugs(r2)).toContain('it-pal-hid');
  });

  it('未登录 → 401（全局 SessionsGuard 既有行为不回归）', async () => {
    expect((await req().get('/projects')).status).toBe(401);
  });
});
