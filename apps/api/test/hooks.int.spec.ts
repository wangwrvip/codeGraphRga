import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { Redis } from 'ioredis';
import { createDataSource } from '@kb/db';
import {
  HOOK_WAKE_KEY_PREFIX, HOOK_WAKE_TTL_SEC, SESSION_TTL_MS, createCredentialCipher, loadPlatformConfig,
} from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 未配置/不匹配一律返回同一个 404：既不泄露项目存在性，也不区分两种失败原因 */
const NOT_FOUND_BODY = { message: 'Not Found', statusCode: 404 };
const TOKEN = 'it-hook-token';
const PATH = (pid: number) => `/hooks/svn/${pid}`;

d('svn post-commit webhook 端点（唤醒信号，集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let redis: Redis;
  let cookie: string;
  let pid: number;        // 已配置 hook token 的项目
  let noCfgPid: number;   // 未配置 hook token 的项目
  const tmp = mkdtempSync(join(tmpdir(), 'kb-hooks-'));
  const wakeKey = (id: number) => `${HOOK_WAKE_KEY_PREFIX}${id}`;

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 保险：本任务不碰 svn，也绝不写真实 products/
    process.env.KB_MASTER_KEY = Buffer.alloc(32, 11).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('hk', $1, 'admin')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-hooks', 'x') ON CONFLICT DO NOTHING`);

    // 项目 A：已配置 hook token（svn_url 用 file:// 假地址，本端点不触碰 svn）
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hooks-cfg', 'x', 'file:///tmp/kb-hooks-fake', 'ready', 'ready' FROM products WHERE slug='it-hooks'`);
    pid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hooks-cfg'`))[0].id;
    // 用与 api 相同的密文格式写入（api 加密 / worker 解密；端点侧按 createCredentialCipher 解密）
    const triple = createCredentialCipher(process.env.KB_MASTER_KEY!).encrypt(TOKEN);
    await ds.query(`UPDATE projects SET hook_token_enc=$1, hook_token_iv=$2, hook_token_tag=$3, hook_token_masked=$4 WHERE id=$5`,
      [triple.enc, triple.iv, triple.tag, 'it***en', pid]);
    // 非 0 的游标：让「端点不碰游标」的断言真正有内容（NULL 前后相等是空断言）
    await ds.query(`UPDATE projects SET last_synced_rev=42 WHERE id=$1`, [pid]);

    // 项目 B：不配 hook token（三列为 NULL）
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hooks-nocfg', 'x', 'file:///tmp/kb-hooks-fake', 'ready', 'ready' FROM products WHERE slug='it-hooks'`);
    noCfgPid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hooks-nocfg'`))[0].id;

    redis = new Redis(cfg.redis.port, cfg.redis.host);
    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'hk', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    const keys = await redis?.keys(`${HOOK_WAKE_KEY_PREFIX}*`).catch(() => []);
    if (keys?.length) await redis.del(...keys).catch(() => undefined);
    await ds?.query(`DELETE FROM sync_events WHERE project_id = ANY($1)`, [[pid, noCfgPid]]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE id = ANY($1)`, [[pid, noCfgPid]]).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await redis?.quit().catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('正确 token → 202 {ok:true}，写入唤醒键且 TTL ∈ (0, HOOK_WAKE_TTL_SEC]', async () => {
    await redis.del(wakeKey(pid));
    const r = await request(app.getHttpServer()).post(PATH(pid)).set('X-KB-Hook-Token', TOKEN);
    expect(r.status).toBe(202);
    expect(r.body).toEqual({ ok: true });
    expect(await redis.get(wakeKey(pid))).toBe('1');
    const ttl = await redis.ttl(wakeKey(pid));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(HOOK_WAKE_TTL_SEC);
  });

  it('重复调用 5 次 → 每次都 202，仍是同一个键、TTL 被刷新、只有 1 个匹配键（幂等无副作用）', async () => {
    await redis.del(wakeKey(pid));
    for (let i = 0; i < 5; i++) {
      const r = await request(app.getHttpServer()).post(PATH(pid)).set('X-KB-Hook-Token', TOKEN);
      expect(r.status).toBe(202);
      expect(r.body).toEqual({ ok: true });
    }
    // 把 TTL 压到 5s 再打一次：若端点只写不刷新，TTL 不会回到 3600
    await redis.expire(wakeKey(pid), 5);
    await request(app.getHttpServer()).post(PATH(pid)).set('X-KB-Hook-Token', TOKEN);
    expect(await redis.ttl(wakeKey(pid))).toBeGreaterThan(HOOK_WAKE_TTL_SEC - 10);
    const matched = await redis.keys(`${HOOK_WAKE_KEY_PREFIX}${pid}`);
    expect(matched).toEqual([wakeKey(pid)]);   // 重复调用只覆盖同一个键，不产生新键
  });

  it('错误 token → 404，且不写唤醒键', async () => {
    await redis.del(wakeKey(pid));
    const r = await request(app.getHttpServer()).post(PATH(pid)).set('X-KB-Hook-Token', 'wrong-token-value');
    expect(r.status).toBe(404);
    expect(r.body).toEqual(NOT_FOUND_BODY);
    expect(await redis.get(wakeKey(pid))).toBeNull();
  });

  it('不传头 → 404', async () => {
    const r = await request(app.getHttpServer()).post(PATH(pid));
    expect(r.status).toBe(404);
    expect(r.body).toEqual(NOT_FOUND_BODY);
  });

  it('项目未配置 hook token → 404（即使传了值），响应体与「不存在」完全一致（不泄露存在性）', async () => {
    const withHeader = await request(app.getHttpServer()).post(PATH(noCfgPid)).set('X-KB-Hook-Token', TOKEN);
    expect(withHeader.status).toBe(404);
    expect(withHeader.body).toEqual(NOT_FOUND_BODY);
    const noHeader = await request(app.getHttpServer()).post(PATH(noCfgPid));
    expect(noHeader.body).toEqual(withHeader.body);
    expect(await redis.get(wakeKey(noCfgPid))).toBeNull();
  });

  it('项目不存在（id=999999）→ 404，响应体与前一种失败一致', async () => {
    const r = await request(app.getHttpServer()).post(PATH(999999)).set('X-KB-Hook-Token', TOKEN);
    expect(r.status).toBe(404);
    expect(r.body).toEqual(NOT_FOUND_BODY);
  });

  it('@Public：未登录可调；带 cookie 与不带 cookie 行为一致', async () => {
    const anon = await request(app.getHttpServer()).post(PATH(pid)).set('X-KB-Hook-Token', TOKEN);
    expect(anon.status).toBe(202);
    const authed = await request(app.getHttpServer()).post(PATH(pid)).set('Cookie', cookie).set('X-KB-Hook-Token', TOKEN);
    expect(authed.status).toBe(anon.status);
    expect(authed.body).toEqual(anon.body);
    // 反向：带 cookie 也不会把错误 token 放行
    const bad = await request(app.getHttpServer()).post(PATH(pid)).set('Cookie', cookie).set('X-KB-Hook-Token', 'wrong-token-value');
    expect(bad.status).toBe(404);
  });

  it('唤醒信号无副作用：不产生 sync_events 记录、不改 last_synced_rev', async () => {
    const eventsBefore = (await ds.query(`SELECT count(*)::int AS n FROM sync_events WHERE project_id=$1`, [pid]))[0].n;
    const revBefore = (await ds.query(`SELECT last_synced_rev FROM projects WHERE id=$1`, [pid]))[0].last_synced_rev;
    expect(revBefore).toBe(42);   // 夹具必须非空，否则下面的「未被改动」是空断言
    const r = await request(app.getHttpServer()).post(PATH(pid)).set('X-KB-Hook-Token', TOKEN);
    expect(r.status).toBe(202);
    const eventsAfter = (await ds.query(`SELECT count(*)::int AS n FROM sync_events WHERE project_id=$1`, [pid]))[0].n;
    const revAfter = (await ds.query(`SELECT last_synced_rev FROM projects WHERE id=$1`, [pid]))[0].last_synced_rev;
    expect(eventsAfter).toBe(eventsBefore);
    expect(revAfter).toEqual(revBefore);
  });

  it('依赖故障不伪装成「找不到」：DB 抛出非 404 异常 → 500（不被归一成 404）', async () => {
    // 只有「项目不存在」才该归一为 404；DB 不可用若也被归一，故障会被伪装成「找不到」而掩盖排障线索。
    const appDs = app.get<DataSource>(DATA_SOURCE);
    const loose = appDs as unknown as { query: unknown };
    const orig = appDs.query.bind(appDs);
    loose.query = () => Promise.reject(new Error('模拟：数据库不可用'));
    try {
      const r = await request(app.getHttpServer()).post(PATH(pid)).set('X-KB-Hook-Token', TOKEN);
      expect(r.status).toBe(500);
      expect(r.body).not.toEqual(NOT_FOUND_BODY);
    } finally {
      loose.query = orig;
    }
  });
});
