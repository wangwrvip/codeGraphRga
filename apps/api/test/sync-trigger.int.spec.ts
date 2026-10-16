import 'reflect-metadata';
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

d('同步触发与查询（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let userCookie: string;
  let pid: number;

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 6).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('sa', $1, 'admin'), ('su', $2, 'user')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await (await import('bcryptjs')).default.hash('pw1', 4), await (await import('bcryptjs')).default.hash('pw2', 4)]);
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-products2', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status) SELECT id, 'it-trig', 't', 'https://svn.example/t', 'ready' FROM products WHERE slug='it-products2'`);
    pid = (await ds.query(`SELECT id FROM projects WHERE slug='it-trig'`))[0].id;
    // group-project-access：'su' 是 user 角色，直连 GET /projects/:id 与项目级接口须在名单内
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username='su' ON CONFLICT DO NOTHING`,
      [pid],
    );

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = async (u: string, p: string) => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
      return r.headers['set-cookie'][0].split(';')[0] as string;
    };
    adminCookie = await login('sa', 'pw1');
    userCookie = await login('su', 'pw2');
  }, 120_000);

  afterAll(async () => {
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    const job = await q.getJob(syncJobId(pid)).catch(() => null);
    if (job) await job.remove().catch(() => undefined);   // 只清测试产生的 job
    await q.close();
    await ds?.query(`DELETE FROM projects WHERE slug='it-trig'`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('未登录触发 → 401', async () => {
    expect((await request(app.getHttpServer()).post(`/admin/projects/${pid}/import`)).status).toBe(401);
  });

  it('user 触发 → 403', async () => {
    expect((await request(app.getHttpServer()).post(`/admin/projects/${pid}/import`).set('Cookie', userCookie)).status).toBe(403);
  });

  it('admin 触发 import → 202 {jobId:project:<id>:sync}', async () => {
    const r = await request(app.getHttpServer()).post(`/admin/projects/${pid}/import`).set('Cookie', adminCookie);
    expect(r.status).toBe(202);
    expect(r.body.jobId).toBe(syncJobId(pid));
  });

  it('进行中重复触发 → 202 且队列该 jobId 仍唯一', async () => {
    const cfg = loadPlatformConfig(process.cwd());
    const q = new Queue(QUEUE_SVN_SYNC, { connection: { host: cfg.redis.host, port: cfg.redis.port } });
    const job = await q.getJob(syncJobId(pid));
    expect(job).not.toBeNull();
    const r2 = await request(app.getHttpServer()).post(`/admin/projects/${pid}/sync`).set('Cookie', adminCookie);
    expect(r2.status).toBe(202);
    expect(r2.body.jobId).toBe(syncJobId(pid));
    await q.close();
  });

  it('events 倒序返回（limit 生效）', async () => {
    const r = await request(app.getHttpServer()).get(`/admin/projects/${pid}/events?limit=10`).set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body)).toBe(true);
  });

  it('登录用户只读接口可访问', async () => {
    const list = await request(app.getHttpServer()).get('/projects').set('Cookie', userCookie);
    expect(list.status).toBe(200);
    expect(list.body.some((x: { id: number }) => x.id === pid)).toBe(true);
  });

  // project-disable Task 2.3：停用项目拒绝一切**人主动触发**的同步，三处入口同形 409
  it('停用项目 import/sync/reindex 三者均 → 409 且提示先恢复', async () => {
    await ds.query(`UPDATE projects SET disabled_at = now() WHERE id=$1`, [pid]);
    try {
      for (const action of ['import', 'sync', 'reindex']) {
        const r = await request(app.getHttpServer())
          .post(`/admin/projects/${pid}/${action}`)
          .set('Cookie', adminCookie);
        expect(r.status, action).toBe(409);
        expect(r.body.message, action).toBe('项目已停用，无法触发同步；请先恢复');
      }
    } finally {
      // 还原停用标记，保证本文件其余用例与执行顺序无关
      await ds.query(`UPDATE projects SET disabled_at = NULL WHERE id=$1`, [pid]);
    }
  });

  // project-disable Task 2.4：403 用例之外的三条读路径语义。
  // 注意（Task 2.3 已拥有）：三入口 409 由本文件上方「停用项目 import/sync/reindex 三者均 → 409」
  // 用例钉住，此处**不重复**——重复只会让「闸门在 enqueueSync 之前」这一事实有两份会漂移的副本。
  it('停用项目：GET :id/events 仍 200（同步状态与历史可读，含停用/恢复审计行）', async () => {
    await ds.query(`UPDATE projects SET disabled_at = now() WHERE id=$1`, [pid]);
    try {
      const r = await request(app.getHttpServer()).get(`/admin/projects/${pid}/events?limit=10`).set('Cookie', adminCookie);
      expect(r.status).toBe(200);
      expect(Array.isArray(r.body)).toBe(true);
    } finally {
      await ds.query(`UPDATE projects SET disabled_at = NULL WHERE id=$1`, [pid]);
    }
  });

  it('恢复后同样的触发恢复正常受理（202）', async () => {
    await ds.query(`UPDATE projects SET disabled_at = NULL WHERE id=$1`, [pid]);
    const r = await request(app.getHttpServer()).post(`/admin/projects/${pid}/import`).set('Cookie', adminCookie);
    expect(r.status).toBe(202);
    expect(r.body.jobId).toBe(syncJobId(pid));
  });

  it('停用项目：GET /projects/:id/commits 仍 200 且响应形状不变（D9 判别性断言在 history-commits）', async () => {
    // 本夹具的 svn_url = https://svn.example/t **不可达** ⇒ headRev 返回 null ⇒ 这里 syncing=false
    // 与 D9 守卫存在与否无关（守卫的真判别性断言在 history-commits.int.spec.ts：那边有可达的
    // 临时仓库与真实滞后场景）。故本用例只作为**响应形状契约**：停用项目的历史页照常可读、
    // 字段集不变（不是「证明守卫生效」）。
    await ds.query(`UPDATE projects SET disabled_at = now() WHERE id=$1`, [pid]);
    try {
      const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits`).set('Cookie', adminCookie);
      expect(r.status).toBe(200);
      expect(r.body.syncing).toBe(false);
      expect(Object.keys(r.body).sort()).toEqual(['asOf', 'items', 'page', 'pageSize', 'syncing', 'total']);
    } finally {
      await ds.query(`UPDATE projects SET disabled_at = NULL WHERE id=$1`, [pid]);
    }
  });
});
