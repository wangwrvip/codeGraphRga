import 'reflect-metadata';
import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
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
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('diff/compare（集成，svnadmin 临时仓库）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let pid: number;
  let downPid: number;
  const tmp = mkdtempSync(join(tmpdir(), 'kb-hist-diff-'));
  const repoUrl = () => `file://${join(tmp, 'repo', 'trunk')}`;   // 项目 URL 指向 trunk（剥离逻辑前提：url=项目目录）

  beforeAll(async () => {
    // r1 a.txt=v1 → r2 a.txt=v2（与 Task 6 骨架相同）
    mkdirSync(join(tmp, 'seed'), { recursive: true });
    writeFileSync(join(tmp, 'seed', 'a.txt'), 'v1\n');
    execSync(`svnadmin create "${join(tmp, 'repo')}"`);
    execSync(`svn import -q -m "r1 初始导入" "${join(tmp, 'seed')}" "${repoUrl()}/trunk"`);
    execSync(`svn checkout -q "${repoUrl()}/trunk" "${join(tmp, 'co')}"`);
    writeFileSync(join(tmp, 'co', 'a.txt'), 'v2\n');
    execSync(`svn commit -q -m "r2 修改" "${join(tmp, 'co')}"`);

    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 10).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('da', $1, 'admin')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-hist-d', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hist-diff', 'x', $1, 'ready', 'ready' FROM products WHERE slug='it-hist-d'`, [repoUrl()]);
    pid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hist-diff'`))[0].id;
    for (const [rev, msg] of [[1, 'r1 初始导入'], [2, 'r2 修改']] as const) {
      await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
        VALUES ($1, $2, 'alice', now(), $3, $4)`, [pid, rev, msg, JSON.stringify(['a.txt'])]);
    }
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hist-ddown', 'x', 'https://127.0.0.1:1/svn/nope', 'ready', 'ready' FROM products WHERE slug='it-hist-d'`);
    downPid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hist-ddown'`))[0].id;

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'da', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM commits WHERE project_id IN ($1,$2)`, [pid, downPid]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE id IN ($1,$2)`, [pid, downPid]).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    delete process.env.KB_PRODUCTS_ROOT;
    await app?.close();
    await ds?.destroy();
  });

  it('未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits/2/diff`)).status).toBe(401);
  });

  it('commitDiff：svn diff -c rev 解析为文件数组（增删行数正确）', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits/2/diff`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(1);
    expect(r.body[0]).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1 });
    expect(r.body[0].hunks[0].lines).toEqual([
      { t: '-', s: 'v1' },
      { t: '+', s: 'v2' },
    ]);
  });

  it('LRU：同 rev 二次命中确实来自缓存（svn_url 改坏后同 rev 仍 200，未缓存 rev 才 503）', async () => {
    const first = await request(app.getHttpServer()).get(`/projects/${pid}/commits/2/diff`).set('Cookie', cookie);
    expect(first.status).toBe(200);

    // 原先只断言两次响应相等——没有缓存时同样成立，证明不了 LRU 被使用。
    // 把上游改坏即可区分：命中缓存的 rev 不再碰 svn，仍 200；未缓存的 rev 只能走 svn，必然 503。
    await ds.query(`UPDATE projects SET svn_url='https://127.0.0.1:1/svn/nope' WHERE id=$1`, [pid]);
    try {
      const hit = await request(app.getHttpServer()).get(`/projects/${pid}/commits/2/diff`).set('Cookie', cookie);
      expect(hit.status).toBe(200);
      expect(hit.body).toEqual(first.body);

      const miss = await request(app.getHttpServer()).get(`/projects/${pid}/commits/99/diff`).set('Cookie', cookie);
      expect(miss.status).toBe(503);   // 证明 svn 确实已不可达 → 上面的 200 只能来自 LRU
    } finally {
      await ds.query(`UPDATE projects SET svn_url=$1 WHERE id=$2`, [repoUrl(), pid]);
    }
  });

  it('compare：两 revision 累积 diff；from>=to → 400', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/compare?from=1&to=2`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body[0]).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1 });
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/compare?from=2&to=1`).set('Cookie', cookie)).status).toBe(400);
  });

  it('降级：不可达项目 diff → 503 { reason: "svn 不可达" }；rev 非法 → 400', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${downPid}/commits/7/diff`).set('Cookie', cookie);
    expect(r.status).toBe(503);
    expect(r.body.reason).toBe('svn 不可达');
    expect((await request(app.getHttpServer()).get(`/projects/${downPid}/commits/xx/diff`).set('Cookie', cookie)).status).toBe(400);
  });
});
