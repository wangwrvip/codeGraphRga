import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';
import { REVIEW_TIMEOUT_REMOVER } from '../src/reviews/types';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 不存在评审的 id：远大于任何 fixture，且是合法整数（不会被 ParseIntPipe 拦成 400） */
const MISSING_ID = 999_999_999;

/**
 * 评审状态流转的权限矩阵（design §4.2）逐格覆盖：
 * 指派人 ✓ / 非指派人 ✗403 / admin ✓（即使不在 assignee 内）/ 未登录 401 / 评审不存在 404 / 终态再流转 409。
 *
 * 越权面：actor 只来自 `req.session.userId`（控制器查库取 role），请求体里的 role/userId 一律不读；
 * 用例里把「以他人身份流转」的做法做成「不带 cookie」与「带他人 cookie」，而不是往 body 里塞 role。
 */
d('评审状态流转 POST /reviews/:id/transition（权限矩阵，集成）', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'kb-reviews-'));
  let app: INestApplication;
  let ds: DataSource;
  let raId: number;      // 指派人（role=user）
  let rbId: number;      // 非指派人（role=user）
  let adminId: number;   // admin（不在 assignee_ids 内）
  let cookieRa: string;
  let cookieRb: string;
  let cookieAdmin: string;
  let pendingId: number;    // status=pending
  let reviewingId: number;  // status=reviewing
  let approvedId: number;   // status=approved
  /** 注入的「移除 review-timeout job」hook 收到的评审 id（T13 的接线点，本任务只断言调用时机） */
  const timeoutRemoved: number[] = [];

  /** 初始态：三条评审各就各位，ai_state 一律 pending（AI 侧与人类侧相互独立） */
  const FIXTURE = [
    { id: () => pendingId, status: 'pending' },
    { id: () => reviewingId, status: 'reviewing' },
    { id: () => approvedId, status: 'approved' },
  ] as const;
  const DECIDED_AT = new Date('2026-09-18T00:00:00Z');

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 保险：本任务不碰 svn，也绝不写真实 products/
    process.env.KB_MASTER_KEY = Buffer.alloc(32, 11).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const hash = await bcrypt.hash('pw12', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-t12-ra', $1, 'user'), ('it-t12-rb', $1, 'user'), ('it-t12-admin', $1, 'admin')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
      [hash],
    );
    const idOf = async (username: string): Promise<number> =>
      (await ds.query(`SELECT id FROM users WHERE username=$1`, [username]))[0].id;
    raId = await idOf('it-t12-ra');
    rbId = await idOf('it-t12-rb');
    adminId = await idOf('it-t12-admin');

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-t12', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-t12-p', 'x', 'file:///tmp/kb-reviews-fake', 'ready', 'ready' FROM products WHERE slug='it-t12'
      ON CONFLICT DO NOTHING`);
    const projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-t12-p'`))[0].id;

    // group-project-access：transition 走项目级守卫——两个 user（it-t12-ra / it-t12-rb）先进名单，
    // 内层「仅被指派评审人可操作」等角色/冲突语义才回到原 403/409（admin 不受名单限制）
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username IN ('it-t12-ra', 'it-t12-rb') ON CONFLICT DO NOTHING`,
      [projectId],
    );

    // 三条评审一次建好（(project_id, revision) 唯一），每次用例前由 beforeEach 复位到初始态
    await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]);
    for (const [revision, status] of [[101, 'pending'], [102, 'reviewing'], [103, 'approved']] as const) {
      await ds.query(
        `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state)
         VALUES ($1,$2,$3,$4,$4,'pending')`,
        [projectId, revision, status, [raId]],
      );
    }
    const byRev = async (revision: number): Promise<number> =>
      (await ds.query(`SELECT id FROM reviews WHERE project_id=$1 AND revision=$2`, [projectId, revision]))[0].id;
    pendingId = await byRev(101);
    reviewingId = await byRev(102);
    approvedId = await byRev(103);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      // 终态后移除超时提醒 job 的注入点：本任务只留 hook，默认 no-op（真实现由 T13 绑定）
      .overrideProvider(REVIEW_TIMEOUT_REMOVER)
      .useValue((review: { id: number }) => { timeoutRemoved.push(review.id); })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
      cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();

    const login = async (username: string): Promise<string> => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ username, password: 'pw12' });
      return r.headers['set-cookie'][0].split(';')[0];
    };
    cookieRa = await login('it-t12-ra');
    cookieRb = await login('it-t12-rb');
    cookieAdmin = await login('it-t12-admin');
  }, 180_000);

  afterAll(async () => {
    const projectId = (await ds?.query(`SELECT id FROM projects WHERE slug='it-t12-p'`))?.[0]?.id;
    await ds?.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE slug='it-t12-p'`).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username IN ('it-t12-ra','it-t12-rb','it-t12-admin')`).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
    await ds?.destroy();
  });

  beforeEach(async () => {
    timeoutRemoved.length = 0;
    await ds.query(`DELETE FROM review_comments WHERE review_id = ANY($1)`, [[pendingId, reviewingId, approvedId]]);
    for (const f of FIXTURE) {
      // 终态那条的 decided_by 故意写成 rb：这样「409 后 decided_by 未被洗掉」才是有内容的断言
      const decided = f.status === 'approved';
      await ds.query(
        `UPDATE reviews SET status=$2, ai_state='pending', decided_at=$3, decided_by=$4 WHERE id=$1`,
        [f.id(), f.status, decided ? DECIDED_AT : null, decided ? rbId : null],
      );
    }
  });

  const post = (id: number, body: unknown, cookie?: string) => {
    const r = request(app.getHttpServer()).post(`/reviews/${id}/transition`).send(body as object);
    return cookie ? r.set('Cookie', cookie) : r;
  };

  const statusOf = async (id: number): Promise<string> =>
    (await ds.query(`SELECT status FROM reviews WHERE id=$1`, [id]))[0].status;

  it('指派人 pending → reviewing：200，DB status=reviewing', async () => {
    const r = await post(pendingId, { to: 'reviewing' }, cookieRa);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: pendingId, status: 'reviewing' });
    // 中间态不记决策人（否则「评审中」看起来像已经有人拍板）
    expect(r.body.decidedAt).toBeNull();
    expect(r.body.decidedBy).toBeNull();
    expect(await statusOf(pendingId)).toBe('reviewing');
  });

  it('指派人 pending → approved：200，decided_at/decided_by 落库，提交人收到站内信（T13 之后生效，本任务先断言 status）', async () => {
    const r = await post(pendingId, { to: 'approved' }, cookieRa);
    expect(r.status).toBe(200);
    const row = (await ds.query(`SELECT status, decided_at, decided_by FROM reviews WHERE id=$1`, [pendingId]))[0];
    expect(row.status).toBe('approved');
    expect(row.decided_at).not.toBeNull();
    expect(row.decided_by).toBe(raId);
    // 响应体形状必须是 camelCase 的 ReviewEntity（裸 query 的 snake_case 行不能直接回给前端）
    expect(r.body).toMatchObject({ status: 'approved', decidedBy: raId });
  });

  it('pending → rejected（直接终审）：200', async () => {
    const r = await post(pendingId, { to: 'rejected' }, cookieRa);
    expect(r.status).toBe(200);
    const row = (await ds.query(`SELECT status, decided_by FROM reviews WHERE id=$1`, [pendingId]))[0];
    expect(row.status).toBe('rejected');
    expect(row.decided_by).toBe(raId);
  });

  it('非指派人 rb 流转 → 403，且 DB status 未变', async () => {
    const r = await post(pendingId, { to: 'reviewing' }, cookieRb);
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('仅被指派评审人可操作');
    expect(await statusOf(pendingId)).toBe('pending');
  });

  it('请求体里的 role/userId 一律不读：非指派人带上 role=admin 与指派人的 userId 仍然 403', async () => {
    const r = await post(pendingId, { to: 'reviewing', role: 'admin', userId: raId }, cookieRb);
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('仅被指派评审人可操作');
    expect(await statusOf(pendingId)).toBe('pending');
  });

  it('admin 流转（即使不在 assignee_ids）→ 200', async () => {
    const assignees = (await ds.query(`SELECT assignee_ids FROM reviews WHERE id=$1`, [pendingId]))[0].assignee_ids;
    expect(assignees).toEqual([raId]);          // 夹具前提：admin 确实不在指派人里
    expect(adminId).not.toBe(raId);
    const r = await post(pendingId, { to: 'approved' }, cookieAdmin);
    expect(r.status).toBe(200);
    expect(await statusOf(pendingId)).toBe('approved');
  });

  it('未登录 → 401', async () => {
    const r = await post(pendingId, { to: 'reviewing' });
    expect(r.status).toBe(401);
    expect(await statusOf(pendingId)).toBe('pending');
  });

  it('review id 不存在 → 404', async () => {
    const r = await post(MISSING_ID, { to: 'reviewing' }, cookieRa);
    expect(r.status).toBe(404);
  });

  it('已 approved 再流转 → 409，且 status 未变', async () => {
    const r = await post(approvedId, { to: 'approved' }, cookieRa);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe('状态不允许该流转');
    const row = (await ds.query(`SELECT status, decided_by FROM reviews WHERE id=$1`, [approvedId]))[0];
    expect(row.status).toBe('approved');
    expect(row.decided_by).toBe(rbId);   // 原判定人未被洗掉，也没有被改写成本次 actor
  });

  it("带 comment 流转：同事务多出一条 review_comments（source='human', author_id=actor, path/line 均 NULL）", async () => {
    const before = (await ds.query(`SELECT count(*)::int AS n FROM review_comments WHERE review_id=$1`, [pendingId]))[0].n;
    const r = await post(pendingId, { to: 'reviewing', comment: '整体看过了，细节稍后行内提' }, cookieRa);
    expect(r.status).toBe(200);
    const rows = await ds.query(`SELECT body, author_id, source, engine, path, line FROM review_comments WHERE review_id=$1`, [pendingId]);
    expect(rows.length).toBe(before + 1);
    const [c] = rows;
    expect(c.body).toBe('整体看过了，细节稍后行内提');
    expect(c.author_id).toBe(raId);
    expect(c.source).toBe('human');
    expect(c.engine).toBeNull();
    expect(c.path).toBeNull();
    expect(c.line).toBeNull();
  });

  it("流转后 status 与 ai_state 相互独立：approved 的评审 ai_state 仍可为 'pending'", async () => {
    const r = await post(reviewingId, { to: 'approved' }, cookieRa);
    expect(r.status).toBe(200);
    const row = (await ds.query(`SELECT status, ai_state FROM reviews WHERE id=$1`, [reviewingId]))[0];
    expect(row.status).toBe('approved');
    expect(row.ai_state).toBe('pending');   // AI 初审没跑完/没开，不影响人类评审照常定稿
  });

  it('终态才移除超时提醒 job：非终态不调用注入的 hook，终态调用一次', async () => {
    const mid = await post(pendingId, { to: 'reviewing' }, cookieRa);
    expect(mid.status).toBe(200);
    expect(timeoutRemoved).not.toContain(pendingId);   // 还在评审中，超时提醒必须留着

    const done = await post(pendingId, { to: 'approved' }, cookieRa);
    expect(done.status).toBe(200);
    expect(timeoutRemoved.filter((id) => id === pendingId)).toEqual([pendingId]);
  });

  it('并发两次相同流转：恰好一个 200、一个 409（条件更新收口 TOCTOU），终态只被写一次', async () => {
    const [a, b] = await Promise.all([
      post(pendingId, { to: 'approved' }, cookieRa),
      post(pendingId, { to: 'approved' }, cookieRa),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await statusOf(pendingId)).toBe('approved');
    // 只有赢家走到终态，所以移除 hook 也只被调用一次
    expect(timeoutRemoved.filter((id) => id === pendingId)).toEqual([pendingId]);
  });

  it('DTO 校验生效：to 非三值 → 400；comment 超 4000 字符 → 400，且都不产生副作用', async () => {
    const badTo = await post(pendingId, { to: 'done' }, cookieRa);
    expect(badTo.status).toBe(400);
    const tooLong = await post(pendingId, { to: 'reviewing', comment: 'x'.repeat(4001) }, cookieRa);
    expect(tooLong.status).toBe(400);
    const comments = (await ds.query(`SELECT count(*)::int AS n FROM review_comments WHERE review_id=$1`, [pendingId]))[0].n;
    expect(comments).toBe(0);
    expect(await statusOf(pendingId)).toBe('pending');
  });

  it('评论写入失败时整笔事务回滚：status 不会被单独提交（同事务的实证）', async () => {
    const before = await statusOf(pendingId);
    expect(before).toBe('pending');
    // PG 的 text 不接受 NUL 字节：让同一事务里的 INSERT 在 UPDATE 之后失败
    const r = await post(pendingId, { to: 'approved', comment: `前${String.fromCharCode(0)}后` }, cookieRa);
    expect(r.status).toBe(500);
    expect(await statusOf(pendingId)).toBe('pending');   // UPDATE 必须跟着回滚
  });
});
