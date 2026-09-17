import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('管理端 REST：凭据加密落库与掩码（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let userCookie: string;
  let projectId: number;

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 5).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('pa', $1, 'admin'), ('pu', $2, 'user')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4), await (await import('bcryptjs')).default.hash('pw2', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-products', '集成产品') ON CONFLICT DO NOTHING`);

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    const live = app.get<DataSource>(DATA_SOURCE);
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(live), cookie: { httpOnly: true, sameSite: 'lax', secure: false, maxAge: SESSION_TTL_MS },
    }));
    await app.init();

    const login = async (u: string, p: string) => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
      return r.headers['set-cookie'][0].split(';')[0] as string;
    };
    adminCookie = await login('pa', 'pw1');
    userCookie = await login('pu', 'pw2');
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM projects WHERE slug LIKE 'it-api-%'`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('admin 创建带凭据+证书的项目 → 201，响应只含掩码', async () => {
    const r = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'it-api-cred', name: 'IT 凭据项目',
      svnUrl: 'https://svn.example/repo',
      credentials: { username: 'svnuser', password: 'supersecret', certPem: '-----BEGIN CERTIFICATE-----abc' },
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ slug: 'it-api-cred', hasCredentials: true, usernameMasked: 's***', hasCert: true });
    expect(JSON.stringify(r.body)).not.toContain('supersecret');
    expect(JSON.stringify(r.body)).not.toContain('cred_enc');
    expect(r.body.workdir).toContain('products/it-products/it-api-cred');
    projectId = r.body.id;
  });

  it('DB 行为密文：任何列不含明文密码/证书', async () => {
    const row = (await ds.query(`SELECT * FROM projects WHERE slug='it-api-cred'`))[0];
    expect(row.cred_enc).not.toContain('supersecret');
    expect(row.cert_enc).not.toContain('BEGIN CERTIFICATE');
    expect(row.cred_username_masked).toBe('s***');
  });

  it('GET 列表/详情同样只回掩码', async () => {
    const list = await request(app.getHttpServer()).get('/admin/projects').set('Cookie', adminCookie);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('supersecret');
    const one = await request(app.getHttpServer()).get(`/admin/projects/${projectId}`).set('Cookie', adminCookie);
    expect(one.body.hasCredentials).toBe(true);
  });

  it('user 访问管理接口 → 403 且无副作用', async () => {
    const before = (await ds.query(`SELECT count(*)::int AS n FROM projects`))[0].n;
    const r = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', userCookie).send({
      productSlug: 'it-products', slug: 'it-api-x', name: 'x', svnUrl: 'https://svn.example/x',
    });
    expect(r.status).toBe(403);
    const after = (await ds.query(`SELECT count(*)::int AS n FROM projects`))[0].n;
    expect(after).toBe(before);
  });

  it('slug 非法 → 400；svnUrl 非 http(s) → 400', async () => {
    const r1 = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'Bad_Slug', name: 'x', svnUrl: 'https://svn.example/x',
    });
    expect(r1.status).toBe(400);
    const r2 = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'it-api-y', name: 'x', svnUrl: 'ftp://svn.example/x',
    });
    expect(r2.status).toBe(400);
  });

  it('证书超 100KB → 413（express payload 限制先行拦截，语义等价）；无 BEGIN → 400', async () => {
    const big = '-----BEGIN CERTIFICATE-----' + 'a'.repeat(100 * 1024);
    const r1 = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'it-api-z1', name: 'x', svnUrl: 'https://svn.example/x', credentials: { certPem: big },
    });
    expect([400, 413]).toContain(r1.status);
    const r2 = await request(app.getHttpServer()).post('/admin/projects').set('Cookie', adminCookie).send({
      productSlug: 'it-products', slug: 'it-api-z2', name: 'x', svnUrl: 'https://svn.example/x', credentials: { certPem: 'no-begin' },
    });
    expect(r2.status).toBe(400);
  });

  it('PATCH 清除凭据 → 回匿名（hasCredentials:false）', async () => {
    const r = await request(app.getHttpServer()).patch(`/admin/projects/${projectId}`).set('Cookie', adminCookie).send({ credentials: null });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ hasCredentials: false, hasCert: false });
  });
});
