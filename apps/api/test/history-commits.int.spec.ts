import 'reflect-metadata';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { Queue } from 'bullmq';
import { createDataSource } from '@kb/db';
import { QUEUE_SVN_SYNC, SESSION_TTL_MS, loadPlatformConfig, syncJobId } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('commits 列表与滞后回源（集成，svnadmin 临时仓库）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let pid: number;
  let downPid: number;
  let scopedPid: number;
  const tmp = mkdtempSync(join(tmpdir(), 'kb-hist-'));
  const repoUrl = () => `file://${join(tmp, 'repo')}`;
  const repo2Url = () => `file://${join(tmp, 'repo2')}`;

  beforeAll(async () => {
    // r1 导入 + r2 修改 → HEAD=2
    mkdirSync(join(tmp, 'seed'), { recursive: true });
    writeFileSync(join(tmp, 'seed', 'a.txt'), 'v1\n');
    execSync(`svnadmin create "${join(tmp, 'repo')}"`);
    execSync(`svn import -q -m "r1 初始导入" "${join(tmp, 'seed')}" "${repoUrl()}/trunk"`);
    execSync(`svn checkout -q "${repoUrl()}/trunk" "${join(tmp, 'co')}"`);
    writeFileSync(join(tmp, 'co', 'a.txt'), 'v2\n');
    execSync(`svn commit -q -m "r2 修改" "${join(tmp, 'co')}"`);

    // 第二个仓库：构造「仓库全局 HEAD 前进、但项目路径未变」的场景（真实 FGV100 即如此：
    // 分支 projectMixmultiple 停在 r4156，仓库全局 HEAD 已到 r4160，r4157-4160 改的是别的目录）。
    // r1 导入 trunk；r2 提交到 other/（不触及 trunk）→ 全局 HEAD=2，trunk 的最后变更版本仍是 1。
    execSync(`svnadmin create "${join(tmp, 'repo2')}"`);
    mkdirSync(join(tmp, 'seed2'), { recursive: true });
    writeFileSync(join(tmp, 'seed2', 'b.txt'), 'v1\n');
    execSync(`svn import -q -m "r1 trunk" "${join(tmp, 'seed2')}" "${repo2Url()}/trunk"`);
    execSync(`svn checkout -q "${repo2Url()}" "${join(tmp, 'co2')}"`);
    mkdirSync(join(tmp, 'co2', 'other'), { recursive: true });
    writeFileSync(join(tmp, 'co2', 'other', 'c.txt'), 'y\n');
    execSync(`svn add -q "${join(tmp, 'co2', 'other')}"`);
    execSync(`svn commit -q -m "r2 仓库其他目录" "${join(tmp, 'co2')}"`);

    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 保险：即使 worker 消费了测试入队的 job，workdir 也落在 tmp，绝不写真实 products/
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 10).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('ha', $1, 'admin')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-hist', 'x') ON CONFLICT DO NOTHING`);

    // 项目 A：指向临时仓库；先只种 r1 缓存（滞后于 HEAD=2）+ 一条 svn ok 事件（asOf）
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hist-lag', 'x', $1, 'ready', 'ready' FROM products WHERE slug='it-hist'`, [repoUrl()]);
    pid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hist-lag'`))[0].id;
    await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
      VALUES ($1, 1, 'alice', now() - interval '1 day', 'r1 初始导入', $2)`, [pid, JSON.stringify(['a.txt'])]);
    await ds.query(`INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1, 'svn', 'ok', '{}')`, [pid]);

    // 项目 B：不可达地址 + 种缓存 → 列表照常（降级）
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hist-down', 'x', 'https://127.0.0.1:1/svn/nope', 'ready', 'ready' FROM products WHERE slug='it-hist'`);
    downPid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hist-down'`))[0].id;
    await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
      VALUES ($1, 7, 'bob', now() - interval '2 day', '旧缓存提交', $2)`, [downPid, JSON.stringify(['x.c'])]);

    // 项目 C：指向 repo2 的 trunk 子路径，缓存已补齐到 trunk 的最后变更版本 r1；
    // repo2 全局 HEAD 已到 r2（改的是 other/）——按路径级 head 判定即「不滞后」。
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hist-scoped', 'x', $1, 'ready', 'ready' FROM products WHERE slug='it-hist'`, [`${repo2Url()}/trunk`]);
    scopedPid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hist-scoped'`))[0].id;
    await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
      VALUES ($1, 1, 'carol', now() - interval '3 day', 'r1 trunk', $2)`, [scopedPid, JSON.stringify(['b.txt'])]);

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = await request(app.getHttpServer()).post('/auth/login').send({ username: 'ha', password: 'pw1' });
    cookie = login.headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    const cfg = loadPlatformConfig(process.cwd());
    for (const id of [pid, downPid, scopedPid]) {
      const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
      const job = await q.getJob(syncJobId(id)).catch(() => null);
      if (job) await job.remove().catch(() => undefined);
      await q.close();
    }
    await ds?.query(`DELETE FROM commits WHERE project_id = ANY($1)`, [[pid, downPid, scopedPid]]).catch(() => undefined);
    await ds?.query(`DELETE FROM sync_events WHERE project_id = ANY($1)`, [[pid, downPid, scopedPid]]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE id = ANY($1)`, [[pid, downPid, scopedPid]]).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
    await ds?.destroy();
  });

  it('未登录 → 401', async () => {
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits`)).status).toBe(401);
  });

  it('滞后：缓存 max(rev)=1 < HEAD=2 → syncing=true 且已入队 sync job；仍返回缓存数据 + asOf', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    expect(r.body.syncing).toBe(true);
    expect(r.body.asOf).toBeTruthy();
    expect(r.body.items[0]).toMatchObject({ revision: 1, author: 'alice', changedCount: 1 });
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    const job = await q.getJob(syncJobId(pid));
    expect(job).toBeTruthy();          // 回源已入队（api 不自己跑 svn log，交给既有管道第④步）
    await q.close();
  });

  it('补齐后不再滞后：种入 r2 → syncing=false', async () => {
    await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
      VALUES ($1, 2, 'alice', now(), 'r2 修改', $2) ON CONFLICT DO NOTHING`, [pid, JSON.stringify(['a.txt'])]);
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits`).set('Cookie', cookie);
    expect(r.body.syncing).toBe(false);
    expect(r.body.total).toBe(2);
  });

  it('head 取项目路径级版本：仓库其他目录的新提交不算滞后 → syncing=false 且不入队', async () => {
    // 回归：曾用 svn info 的 Revision（仓库全局 HEAD=2）对比缓存（trunk 最后变更 r1），
    // 因 r2 改的是 other/，maxRev 永远追不上 HEAD，syncing 恒真且每次请求都重复入队。
    const r = await request(app.getHttpServer()).get(`/projects/${scopedPid}/commits`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    expect(r.body.syncing).toBe(false);
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    expect(await q.getJob(syncJobId(scopedPid))).toBeFalsy();
    await q.close();
  });

  it('过滤与分页：author/from/to/q、钳位（page≥1、pageSize≤100）、非法日期 400', async () => {
    const byAuthor = await request(app.getHttpServer()).get(`/projects/${pid}/commits?author=alice`).set('Cookie', cookie);
    expect(byAuthor.body.total).toBe(2);
    const byKw = await request(app.getHttpServer()).get(`/projects/${pid}/commits?q=${encodeURIComponent('初始')}`).set('Cookie', cookie);
    expect(byKw.body.total).toBe(1);
    const future = await request(app.getHttpServer()).get(`/projects/${pid}/commits?from=2099-01-01`).set('Cookie', cookie);
    expect(future.body.total).toBe(0);
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits?page=0`).set('Cookie', cookie)).body.page).toBe(1);
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits?pageSize=999`).set('Cookie', cookie)).body.pageSize).toBe(100);
    expect((await request(app.getHttpServer()).get(`/projects/${pid}/commits?from=2099/01/01`).set('Cookie', cookie)).status).toBe(400);
  });

  it('降级：svn 不可达项目列表照常 200（syncing=false，head 探测失败被吞掉）', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${downPid}/commits`).set('Cookie', cookie);
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    expect(r.body.syncing).toBe(false);
    expect(r.body.items[0].revision).toBe(7);
  });

  it('head 探测失败有负缓存：svn 不可达时第二次请求不再 spawn svn', async () => {
    // head 探测每次都会 spawn 一个 svn 进程 → 在 PATH 前置一个假 svn 并计数，直接观测调用次数。
    // 没有负缓存时，每个 /commits 请求都会重新 spawn（且要等完整超时），这是读路径上的放大风险。
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-hist-probe', 'x', 'https://127.0.0.1:1/svn/nope-probe', 'ready', 'ready' FROM products WHERE slug='it-hist'`);
    const probePid = (await ds.query(`SELECT id FROM projects WHERE slug='it-hist-probe'`))[0].id;

    const stubDir = join(tmp, 'stubbin');
    const logFile = join(tmp, 'svn-calls.log');
    mkdirSync(stubDir, { recursive: true });
    writeFileSync(join(stubDir, 'svn'), `#!/bin/sh\necho "$@" >> "${logFile}"\nexit 1\n`, { mode: 0o755 });
    const calls = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length : 0);

    const origPath = process.env.PATH;
    process.env.PATH = `${stubDir}:${origPath}`;
    try {
      const r1 = await request(app.getHttpServer()).get(`/projects/${probePid}/commits`).set('Cookie', cookie);
      expect(r1.status).toBe(200);
      expect(r1.body.syncing).toBe(false);        // 探测失败 → 按降级处理（不 5xx）
      expect(calls()).toBeGreaterThanOrEqual(1);  // 证明假 svn 确实被调用到（否则下面的断言恒真）
      const afterFirst = calls();

      await request(app.getHttpServer()).get(`/projects/${probePid}/commits`).set('Cookie', cookie);
      expect(calls()).toBe(afterFirst);           // 负缓存命中：第二次不再 spawn
    } finally {
      process.env.PATH = origPath;
      await ds.query(`DELETE FROM projects WHERE id=$1`, [probePid]).catch(() => undefined);
    }
  });

  // project-disable Task 2.4（D9 守卫的**判别性**回归证据）：本文件是唯一能真正走到该分支的地方
  // ——pid 指向可达的临时仓库（HEAD=2），把缓存回退到 maxRev=1 就恢复了真滞后场景。
  // 反证：把 history.service.ts 的 `!row.disabled_at` 去掉，同一请求会回 syncing=true 并真的入队。
  it('停用项目：滞后分支被 D9 守卫关闭 → syncing=false 且不入队（asOf 仍返回）', async () => {
    const cfg = loadPlatformConfig(process.cwd());
    const queueFor = () => new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    // ① 重建滞后：前面的「补齐后不再滞后」用例已把 r2 种进缓存（maxRev=2=HEAD），删掉它 →
    //    maxRev=1 < HEAD=2，回到真滞后（否则本用例的 syncing=false 是平凡通过，证不了任何东西）；
    // ② 清掉队列里该项目的残留 job（「滞后」用例**故意**留了一个，它断言 job 非空）；
    // ③ 置停用。
    const q0 = queueFor();
    const stale = await q0.getJob(syncJobId(pid)).catch(() => null);
    if (stale) await stale.remove().catch(() => undefined);
    await q0.close();
    await ds.query(`DELETE FROM commits WHERE project_id=$1 AND revision=2`, [pid]);
    await ds.query(`UPDATE projects SET disabled_at = now() WHERE id=$1`, [pid]);
    try {
      const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits`).set('Cookie', cookie);
      expect(r.status).toBe(200);
      expect(r.body.syncing).toBe(false);   // 守卫关掉滞后回源：停用项目不做读时入队
      expect(r.body.asOf).toBeTruthy();     // 响应形状不变：仍回缓存 + asOf
      const q = queueFor();
      // 判别性断言：滞后又停用 ⇒ 队列里该项目的 job 必须不存在
      expect(await q.getJob(syncJobId(pid))).toBeFalsy();
      await q.close();
    } finally {
      // 复原：r2 放回缓存、清掉停用标记 ⇒ 本文件保持与执行顺序无关
      await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
        VALUES ($1, 2, 'alice', now(), 'r2 修改', $2) ON CONFLICT DO NOTHING`, [pid, JSON.stringify(['a.txt'])]);
      await ds.query(`UPDATE projects SET disabled_at = NULL WHERE id=$1`, [pid]);
    }
  });
});
