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

d('检索 REST（集成，FGV100 真实只读）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let pid: number;
  let pendingPid: number;

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 7).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('ra', $1, 'admin')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4)]);
    // FGV100 只读真实数据：项目行指向真实 products/surveillance/fgv100（本测试绝不写 products/）
    await ds.query(`INSERT INTO products (slug, name) VALUES ('surveillance', '监控') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'fgv100', 'FGV100', 'https://svn.example/fgv100', 'ready', 'ready' FROM products WHERE slug='surveillance'
      ON CONFLICT DO NOTHING`);
    pid = (await ds.query(`SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='surveillance' AND p.slug='fgv100'`))[0].id;

    // 索引未就绪的同产品项目：用于断言三个检索端点统一 409（而非让 CLI 失败冒成 500）
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-search-pending', 'pending', 'https://svn.example/p', 'creating', 'pending' FROM products WHERE slug='surveillance'
      ON CONFLICT DO NOTHING`);
    pendingPid = (await ds.query(`SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='surveillance' AND p.slug='it-search-pending'`))[0].id;

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'ra', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM projects WHERE slug IN ('fgv100','it-search-pending') AND product_id IN (SELECT id FROM products WHERE slug='surveillance')`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/search?q=x`)).status).toBe(401);
  });

  it('符号检索 picStore_DISK → 命中 libStore/StorePicMgr.c:513，url 为三元定位链接', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=picStore_DISK`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    const hit = r.body.find((x: { name: string }) => x.name === 'picStore_DISK');
    expect(hit).toBeTruthy();
    expect(hit.path).toBe('libStore/StorePicMgr.c');
    expect(hit.line).toBe(513);
    expect(hit.url).toBe('/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513');
  });

  it('callers 非空且带 url；callees 端点 200', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/symbols/picStore_DISK/callers`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThan(0);
    expect(r.body[0].url).toMatch(/^\/browse\/surveillance\/fgv100\//);
    const c = await request(app.getHttpServer()).get(`/projects/${pid}/symbols/picStoreFromFile/callees`).set('Cookie', cookie);
    expect(c.status).toBe(200);
  });

  it('校验：q 空 400、mode 非法 400、limit 钳位生效（上下界都验）、项目不存在 404', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/search?q=`).set('Cookie', cookie)).status).toBe(400);
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/search?q=x&mode=regex`).set('Cookie', cookie)).status).toBe(400);

    // 原先只断言 <=50——默认 20 也满足，区分不了"钳位生效"与"参数被忽略"。
    // 现在分别锁定上下界（FGV100 语料中 "a" 的命中远多于 50 条）。
    const one = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=a&limit=1`).set('Cookie', cookie);
    expect(one.status).toBe(200);
    expect(one.body).toHaveLength(1);

    const zero = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=a&limit=0`).set('Cookie', cookie);
    expect(zero.body).toHaveLength(1);      // 下界钳到 1：既不是 0，也不是默认 20

    const huge = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=a&limit=999`).set('Cookie', cookie);
    expect(huge.body).toHaveLength(50);     // 上界钳到 50

    expect((await request(app.getHttpServer()).get('/projects/999999/search?q=x').set('Cookie', cookie)).status).toBe(404);
  });

  it('索引未就绪的项目：符号/全文/调用链一律 409（不再让 CLI 失败冒成 500）', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pendingPid}/search?q=x`).set('Cookie', cookie)).status).toBe(409);
    expect((await request(app.getHttpServer()).get(`/projects/${pendingPid}/search?q=x&mode=full`).set('Cookie', cookie)).status).toBe(409);
    expect((await request(app.getHttpServer()).get(`/projects/${pendingPid}/symbols/x/callers`).set('Cookie', cookie)).status).toBe(409);
  });

  it('全文检索：中文 docstring 整段命中（FGV100 实测词）', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=${encodeURIComponent('移动窗口')}&mode=full`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThan(0);
    expect(r.body[0]).toMatchObject({ url: expect.stringMatching(/^\/browse\/surveillance\/fgv100\//) });
  });

  it('以 - 开头的搜索词不被当 CLI flag（正常 200、0 结果）', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/search?q=${encodeURIComponent('-notflag')}`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
  });
});
