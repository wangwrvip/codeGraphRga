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
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { createPatRow, generatePat, verifyPat } from '@kb/kb-core';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * /me/tokens 自服务端点（集成，T5）。安全红线：
 * - 明文 token 只在 POST 201 响应里回显一次；库里只有 sha256；GET 列表绝无 hash/明文。
 * - verifyPat 闭环（int 内直接 import kb-core，证明 api↔kb-core 接线；MCP 侧 T11 再接）。
 * - DELETE 非本人/不存在/已吊销一律 404，不区分原因。
 * 主登录用户 tk 的角色是普通 user——全部用例同时证明「自服务不要求 admin」。
 */
d('/me/tokens 自服务端点（PAT 生成/列表/吊销，集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let tkId: number;      // 主登录用户（角色 user）
  let tk2Id: number;     // 他人用户
  let otherTokenId: number; // tk2 的令牌（beforeAll 直建，用于「删他人 → 404」）
  let myPatId: number;   // POST 生成的本人令牌 id
  let myToken: string;   // 明文（只在 POST 响应里拿到一次）
  const tmp = mkdtempSync(join(tmpdir(), 'kb-tokens-'));

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 本任务不碰 svn，绝不写真实 products/
    process.env.KB_MASTER_KEY = Buffer.alloc(32, 12).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    const bcrypt = (await import('bcryptjs')).default;
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('tk', $1, 'user')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`, [await bcrypt.hash('pw1', 4)]);
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('tk2', $1, 'user')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`, [await bcrypt.hash('pw2', 4)]);
    tkId = (await ds.query(`SELECT id FROM users WHERE username='tk'`))[0].id;
    tk2Id = (await ds.query(`SELECT id FROM users WHERE username='tk2'`))[0].id;
    otherTokenId = (await createPatRow(ds, tk2Id, '他人令牌', generatePat())).id;

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'tk', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM personal_access_tokens WHERE user_id = ANY($1)`, [[tkId, tk2Id]]).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE id = ANY($1)`, [[tkId, tk2Id]]).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
    await ds?.destroy();
  });

  it('POST 生成 → 201 响应含 token（kbp_ 前缀）；DB 里只有 sha256（长度 64 且 ≠ 明文）、prefix 落库', async () => {
    const r = await request(app.getHttpServer()).post('/me/tokens').set('Cookie', cookie).send({ name: '测试令牌' });
    expect(r.status).toBe(201);
    expect(typeof r.body.token).toBe('string');
    expect(r.body.token.startsWith('kbp_')).toBe(true);
    myPatId = r.body.id;
    myToken = r.body.token;
    const row = (await ds.query(`SELECT token_hash, prefix FROM personal_access_tokens WHERE id = $1`, [myPatId]))[0];
    expect(row.token_hash).toHaveLength(64);
    expect(row.token_hash).not.toBe(myToken);
    expect(row.prefix).toBe(myToken.slice(0, 8));
  });

  it('GET 列表 → 只含 id/name/prefix/lastUsedAt/revokedAt/createdAt；响应不含 token 明文与 hash', async () => {
    const hash = (await ds.query(`SELECT token_hash FROM personal_access_tokens WHERE id = $1`, [myPatId]))[0].token_hash;
    const r = await request(app.getHttpServer()).get('/me/tokens').set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(1);
    expect(Object.keys(r.body[0]).sort()).toEqual(['createdAt', 'id', 'lastUsedAt', 'name', 'prefix', 'revokedAt']);
    // 全文断言：明文与 hash 都不得以任何形式出现在响应里
    expect(r.text).not.toContain(myToken);
    expect(r.text).not.toContain(hash);
    expect(JSON.stringify(r.body)).not.toContain(myToken);
    expect(JSON.stringify(r.body)).not.toContain(hash);
  });

  it('verifyPat 闭环：POST 返回的明文命中身份；吊销（DELETE）后 → null', async () => {
    const before = await verifyPat(ds, myToken);
    expect(before).toEqual({ patId: myPatId, userId: tkId, username: 'tk', role: 'user' });
    const del = await request(app.getHttpServer()).delete(`/me/tokens/${myPatId}`).set('Cookie', cookie);
    expect(del.status).toBe(204);
    expect(await verifyPat(ds, myToken)).toBeNull();
  });

  it('DELETE 已吊销 token → 404（显式钉死重复吊销语义，T5 审查 MINOR-3）', async () => {
    // myPatId 已在上面 verifyPat 闭环用例里吊销；再删同一 id 仍须 404（已吊销不区分原因）
    const again = await request(app.getHttpServer()).delete(`/me/tokens/${myPatId}`).set('Cookie', cookie);
    expect(again.status).toBe(404);
  });

  it('DELETE 他人 token → 404；DELETE 不存在 id → 404', async () => {
    const other = await request(app.getHttpServer()).delete(`/me/tokens/${otherTokenId}`).set('Cookie', cookie);
    expect(other.status).toBe(404);
    const missing = await request(app.getHttpServer()).delete('/me/tokens/999999').set('Cookie', cookie);
    expect(missing.status).toBe(404);
  });

  it('DELETE 后再 GET：revokedAt 非空', async () => {
    const r = await request(app.getHttpServer()).get('/me/tokens').set('Cookie', cookie);
    expect(r.status).toBe(200);
    const mine = r.body.find((x: { id: number }) => x.id === myPatId);
    expect(mine).toBeTruthy();
    expect(mine.revokedAt).not.toBeNull();
  });

  it('未登录 → 401；普通 user 角色可自服务（前面全部用例即证明，不要求 admin）', async () => {
    const role = (await ds.query(`SELECT role FROM users WHERE id = $1`, [tkId]))[0].role;
    expect(role).toBe('user');   // 夹具自证：主用户不是 admin
    expect((await request(app.getHttpServer()).get('/me/tokens')).status).toBe(401);
    expect((await request(app.getHttpServer()).post('/me/tokens').send({ name: 'x' })).status).toBe(401);
    expect((await request(app.getHttpServer()).delete('/me/tokens/1')).status).toBe(401);
  });

  it('name 空 / 超 64 → 400 中文错误', async () => {
    const empty = await request(app.getHttpServer()).post('/me/tokens').set('Cookie', cookie).send({ name: '' });
    expect(empty.status).toBe(400);
    expect(JSON.stringify(empty.body)).toContain('名称');
    const tooLong = await request(app.getHttpServer()).post('/me/tokens').set('Cookie', cookie).send({ name: 'x'.repeat(65) });
    expect(tooLong.status).toBe(400);
    expect(JSON.stringify(tooLong.body)).toContain('名称');
  });
});
