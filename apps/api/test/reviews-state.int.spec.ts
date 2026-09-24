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
 * 多票共识流转（Design §3）集成：逐人表态 + 全票聚合逐格覆盖——
 * 首票升 reviewing / 全票（或单人退化）定稿 / 一票否决整体 rejected / 重复表态 409 / 终态 409。
 *
 * 权限收敛为「仅被指派评审人」：admin 不再有越权定稿权，与普通非指派同文案 403（不泄露角色差异）。
 * 越权面：actor 只来自 `req.session.userId`，请求体里的 role/userId 一律不读（ValidationPipe 先剥掉）；
 * 用例里把「伪造身份」做成「带他人 cookie」与「往 body 塞 role」，两者都必须无效。
 */
d('评审逐人表态聚合 POST /reviews/:id/transition（多票共识，集成）', () => {
  let tmp: string;
  let app: INestApplication;
  let ds: DataSource;
  let raId: number;      // 指派人（role=user）
  let rbId: number;      // 第二评审人 / 非指派人（role=user）
  let adminId: number;   // admin（不在任何 assignee_ids 内）
  const cookieOf = (username: string): string => {
    const ck = cookieByUser.get(username);
    if (!ck) throw new Error(`cookie 未登录：${username}`);
    return ck;
  };
  const cookieByUser = new Map<string, string>();
  let projectId: number;
  let ID101: number;   // assignee=[ra, rb]，pending（双指派）
  let ID102: number;   // assignee=[ra]，pending（单人退化）
  let ID103: number;   // assignee=[ra]，approved 且 decided_by=rb（终态夹具）
  /** 注入的「移除 review-timeout job」hook 收到的评审 id（终态副作用的断言缝） */
  const timeoutRemoved: number[] = [];

  const DECIDED_AT = new Date('2026-09-18T00:00:00Z');

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-reviews-mrc-'));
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
        ('it-mrc-ra', $1, 'user'), ('it-mrc-rb', $1, 'user'), ('it-mrc-admin', $1, 'admin')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
      [hash],
    );
    const idOf = async (username: string): Promise<number> =>
      (await ds.query(`SELECT id FROM users WHERE username=$1`, [username]))[0].id;
    raId = await idOf('it-mrc-ra');
    rbId = await idOf('it-mrc-rb');
    adminId = await idOf('it-mrc-admin');

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-mrc-p', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-mrc-main', 'x', 'file:///tmp/kb-reviews-mrc-fake', 'ready', 'ready' FROM products WHERE slug='it-mrc-p'
      ON CONFLICT DO NOTHING`);
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-mrc-main'`))[0].id;

    // group-project-access：transition 走项目级守卫——两个 user（it-mrc-ra / it-mrc-rb）先进名单，
    // 内层「仅被指派评审人可操作」等角色/冲突语义才回到原 403/409（admin 不受名单限制）
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username IN ('it-mrc-ra', 'it-mrc-rb') ON CONFLICT DO NOTHING`,
      [projectId],
    );

    // 三条评审一次建好（(project_id, revision) 唯一），每次用例前由 beforeEach 复位到初始态；
    // id 用 RETURNING 取回，不写死自增值
    await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]);
    const insertReview = async (
      revision: number,
      assignees: number[],
      status: 'pending' | 'approved',
      decidedBy: number | null = null,
    ): Promise<number> => {
      const rows = (await ds.query(
        `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state, decided_at, decided_by)
         VALUES ($1,$2,$3,$4,$4,'pending',$5,$6) RETURNING id`,
        [projectId, revision, status, assignees, status === 'approved' ? DECIDED_AT : null, decidedBy],
      )) as Array<{ id: number }>;
      return rows[0].id;
    };
    ID101 = await insertReview(101, [raId, rbId], 'pending');
    ID102 = await insertReview(102, [raId], 'pending');
    ID103 = await insertReview(103, [raId], 'approved', rbId);

    // 详情读面（GET /reviews/:id）要求 commits 行存在：缺失时 detail() 抛 500「该评审对应的提交记录不存在」。
    // 只补用例 ⑮ 实际读的 rev101；projects 行删除时该行随 ON DELETE CASCADE 一并清掉
    await ds.query(
      `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
       VALUES ($1, 101, 'alice', now(), 'it-mrc r101', $2) ON CONFLICT (project_id, revision) DO NOTHING`,
      [projectId, JSON.stringify(['a.c'])],
    );

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      // 终态后移除超时提醒 job 的注入点：记录调用供终态副作用断言（真实现由 review-timeout 队列绑定）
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
    cookieByUser.set('it-mrc-ra', await login('it-mrc-ra'));
    cookieByUser.set('it-mrc-rb', await login('it-mrc-rb'));
    cookieByUser.set('it-mrc-admin', await login('it-mrc-admin'));
  }, 180_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE slug='it-mrc-main'`).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-mrc-p'`).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username IN ('it-mrc-ra','it-mrc-rb','it-mrc-admin')`).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
    await ds?.destroy();
  });

  beforeEach(async () => {
    timeoutRemoved.length = 0;
    await ds.query(`DELETE FROM review_verdicts WHERE review_id = ANY($1)`, [[ID101, ID102, ID103]]);
    await ds.query(`DELETE FROM review_comments WHERE review_id = ANY($1)`, [[ID101, ID102, ID103]]);
    await ds.query(`UPDATE reviews SET status='pending', decided_by=NULL, decided_at=NULL, ai_state='pending', assignee_ids=$2 WHERE id=$1`, [ID101, [raId, rbId]]);
    await ds.query(`UPDATE reviews SET status='pending', decided_by=NULL, decided_at=NULL, ai_state='pending', assignee_ids=$2 WHERE id=$1`, [ID102, [raId]]);
    await ds.query(`UPDATE reviews SET status='approved', decided_by=$2, decided_at=$3, ai_state='pending', assignee_ids=$4 WHERE id=$1`, [ID103, rbId, DECIDED_AT, [raId]]);
  });

  /** 缺省 cookie = ra（it-mrc-ra，ID101/ID102 的指派评审人） */
  const transition = (id: number, body: Record<string, unknown>, ck?: string) =>
    request(app.getHttpServer()).post(`/reviews/${id}/transition`).set('cookie', ck ?? cookieOf('it-mrc-ra')).send(body);

  const verdictCount = async (id: number): Promise<number> =>
    ((await ds.query(`SELECT count(*)::int AS n FROM review_verdicts WHERE review_id=$1`, [id])) as Array<{ n: number }>)[0].n;

  it("① to:reviewing 目标废止 → 400 文案，无副作用", async () => {
    const r = await transition(ID101, { to: 'reviewing' });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('to 必须是 approved/rejected 之一');
    expect(await verdictCount(ID101)).toBe(0);
  });
  it("② ra 首票通过 rev101 → 200 reviewing，decided_* 仍空，verdict 落行", async () => {
    const r = await transition(ID101, { to: 'approved' });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('reviewing');
    expect(r.body.decidedAt ?? (r.body as Record<string, unknown>).decided_at).toBeFalsy();
    expect(await verdictCount(ID101)).toBe(1);
  });
  it("③ rb 末票 → approved，decided_by=rb（末票人），verdict 共 2 行", async () => {
    await transition(ID101, { to: 'approved' });
    const r = await transition(ID101, { to: 'approved' }, cookieOf('it-mrc-rb'));
    expect(r.body.status).toBe('approved');
    expect((r.body as Record<string, unknown>).decided_by ?? r.body.decidedBy).toBe(rbId);
    expect(await verdictCount(ID101)).toBe(2);
  });
  it("④ 一票否决立即整体 rejected；终态后再表态 409「状态不允许该流转」", async () => {
    await transition(ID101, { to: 'approved' });                       // → reviewing
    const rj = await transition(ID101, { to: 'rejected' }, cookieOf('it-mrc-rb'));
    expect(rj.status).toBe(200);
    expect((rj.body as Record<string, unknown>).status).toBe('rejected');
    const again = await transition(ID101, { to: 'approved' });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('状态不允许该流转');
  });
  it("⑤ 单人退化：rev102 ra approve → 立即 approved", async () => {
    const r = await transition(ID102, { to: 'approved' });
    expect(r.body.status).toBe('approved');
  });
  it("⑥ 重复表态：第一次 200，第二次 409「已表态过，不可重复表态」，verdict 恒 1 行", async () => {
    // 用双指派的 ID101：单人 ID102 首票即终态，第二次会先撞「状态不允许该流转」，到不了 23505 分支
    expect((await transition(ID101, { to: 'approved' })).status).toBe(200);
    const again = await transition(ID101, { to: 'approved' });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('已表态过，不可重复表态');
    expect(await verdictCount(ID101)).toBe(1);
  });
  it("⑦ 非指派 rb 对 rev102 → 403「仅被指派评审人可操作」", async () => {
    const r = await transition(ID102, { to: 'approved' }, cookieOf('it-mrc-rb'));
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('仅被指派评审人可操作');
  });
  it("⑧ admin 非指派对 rev101 → 403 同文案（无越权定稿权）", async () => {
    const r = await transition(ID101, { to: 'approved' }, cookieOf('it-mrc-admin'));
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('仅被指派评审人可操作');
    expect(adminId).not.toBe(raId);   // 夹具前提：admin 确实不在指派人里
  });
  it("⑨ 客户端伪造角色/身份不奏效：rb 带 role/userId 字段仍 403", async () => {
    // 用 rb 非指派的 ID102：夹具里 ID101 的 rb 本就是指派评审人（200 是正常表态）
    const r = await transition(ID102, { to: 'approved', role: 'admin', userId: raId }, cookieOf('it-mrc-rb'));
    expect(r.status).toBe(403);
  });
  it("⑩ 未登录 401；不存在的评审 999999999 → 404「评审不存在」", async () => {
    const anon = await request(app.getHttpServer()).post(`/reviews/${ID101}/transition`).send({ to: 'approved' });
    expect(anon.status).toBe(401);
    const missing = await transition(MISSING_ID, { to: 'approved' });
    expect(missing.status).toBe(404);
    expect(missing.body.message).toBe('评审不存在');
  });
  it("⑪ 终态 rev103 表态 → 409「状态不允许该流转」，decided_by 仍 rb", async () => {
    const r = await transition(ID103, { to: 'rejected' });
    expect(r.status).toBe(409);
    expect(r.body.message).toBe('状态不允许该流转');
    const row = (await ds.query(`SELECT decided_by FROM reviews WHERE id=$1`, [ID103])) as Array<{ decided_by: number }>;
    expect(row[0].decided_by).toBe(rbId);
  });
  it("⑫ comment 同事务落 review_comments；NUL 字节致 500 时 verdict 一并回滚", async () => {
    const ok = await transition(ID102, { to: 'approved', comment: '  行  ' });
    expect(ok.status).toBe(200);
    const c = (await ds.query(`SELECT body, source FROM review_comments WHERE review_id=$1`, [ID102])) as Array<{ body: string; source: string }>;
    expect(c[0]).toMatchObject({ body: '行', source: 'human' });
    // PG 的 text 不接受 NUL 字节：让同一事务里的评论 INSERT 在表态 INSERT 之后失败
    const bad = await request(app.getHttpServer()).post(`/reviews/${ID101}/transition`).set('cookie', cookieOf('it-mrc-ra'))
      .send({ to: 'approved', comment: `前${String.fromCharCode(0)}后` });
    expect([500, 400]).toContain(bad.status);
    expect(await verdictCount(ID101)).toBe(0);   // PG 拒 NUL → 事务整体回滚，表态行不存在
  });
  it("⑬ 并发双击：两笔同评审同人并发 → 恰一 200 一 409，verdict 恰 1 行", async () => {
    const [a, b] = await Promise.all([
      request(app.getHttpServer()).post(`/reviews/${ID102}/transition`).set('cookie', cookieOf('it-mrc-ra')).send({ to: 'approved' }),
      request(app.getHttpServer()).post(`/reviews/${ID102}/transition`).set('cookie', cookieOf('it-mrc-ra')).send({ to: 'approved' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await verdictCount(ID102)).toBe(1);
  });
  it("⑭ 首票不撤超时任务；终态恰好撤销一次（注入的 REVIEW_TIMEOUT_REMOVER hook）", async () => {
    await transition(ID101, { to: 'approved' });   // ra 首票 → reviewing（非终态）
    expect(timeoutRemoved).not.toContain(ID101);   // 还在评审中，超时提醒必须留着

    await transition(ID101, { to: 'approved' }, cookieOf('it-mrc-rb'));   // rb 末票 → approved
    expect(timeoutRemoved.filter((id) => id === ID101)).toEqual([ID101]);
  });
  it("⑮ 详情读面：verdicts 逐人表态 + assignees 名单", async () => {
    await transition(ID101, { to: 'approved' });                       // ra 首票
    const r = await request(app.getHttpServer()).get(`/reviews/${ID101}`).set('cookie', cookieOf('it-mrc-admin'));
    expect(r.status).toBe(200);
    expect(r.body.verdicts).toEqual([
      { userId: raId, username: 'it-mrc-ra', verdict: 'approved', decidedAt: expect.any(String) },
    ]);
    expect(r.body.assignees).toEqual([
      { id: raId, username: 'it-mrc-ra' }, { id: rbId, username: 'it-mrc-rb' },
    ]);
  });
});
