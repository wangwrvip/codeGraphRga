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
import { REVIEW_DELEGATION_NOTIFIER, type DelegationNotice } from '../src/reviews/review-delegation.service';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 不存在评审的 id：远大于任何 fixture，且是合法整数（不会被 ParseIntPipe 拦成 400） */
const MISSING_ID = 999_999_999;

/**
 * 评审转派（review-delegation）集成：当前评审人把自己替换成可访问项目的其他用户。
 *
 * 夹具（同项目 it-dlg-main，白名单成员 a/b/c/d/e/z/k；x 不在名单）：
 *   a 初始评审人 · b 第二评审人 / 非参与人 · c/d 转派目标 · e 旁观成员 · x 无项目权限
 *   z 已停用（在名单内）· k customizer（在名单内）· admin 超级管理员
 * 四条评审：r101 [a] pending（主用例）· r102 [a,b] pending（多评审人 / 已表态）·
 *          r103 [a] approved（终态）· r104 [a] pending（永不转派，钉「未转派评审行为不变」）。
 *
 * 两条注入缝：REVIEW_DELEGATION_NOTIFIER（通知落点）与 REVIEW_TIMEOUT_REMOVER（超时任务撤销）都换成记录器，
 * 不碰 Redis 就能断言「通知恰一次」与「转派不撤超时任务」。
 */
d('评审转派 POST /reviews/:id/delegate（review-delegation，集成）', () => {
  let tmp: string;
  let app: INestApplication;
  let ds: DataSource;
  let projectId: number;
  const U = {
    A: 'it-dlg-a', B: 'it-dlg-b', C: 'it-dlg-c', D: 'it-dlg-d', E: 'it-dlg-e',
    X: 'it-dlg-x', Z: 'it-dlg-z', K: 'it-dlg-k', ADMIN: 'it-dlg-admin',
  } as const;
  const id: Record<string, number> = {};
  const cookieByUser = new Map<string, string>();
  const notices: DelegationNotice[] = [];
  const timeoutRemoved: number[] = [];
  let ID101: number;
  let ID102: number;
  let ID103: number;
  let ID104: number;
  const DECIDED_AT = new Date('2026-11-01T00:00:00Z');

  const allIds = (): number[] => [ID101, ID102, ID103, ID104];

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-reviews-dlg-'));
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
        ('it-dlg-a', $1, 'user'), ('it-dlg-b', $1, 'user'), ('it-dlg-c', $1, 'user'), ('it-dlg-d', $1, 'user'),
        ('it-dlg-e', $1, 'user'), ('it-dlg-x', $1, 'user'), ('it-dlg-z', $1, 'user'), ('it-dlg-k', $1, 'customizer'),
        ('it-dlg-admin', $1, 'admin')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, disabled = false`,
      [hash],
    );
    // 停用用户：先以启用态插入再置位（ON CONFLICT 复位用），z 只作转派目标，不登录（停用登录是 401）
    await ds.query(`UPDATE users SET disabled = true WHERE username = 'it-dlg-z'`);
    const idOf = async (username: string): Promise<number> =>
      (await ds.query(`SELECT id FROM users WHERE username=$1`, [username]))[0].id;
    for (const u of Object.values(U)) id[u] = await idOf(u);

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-dlg-p', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-dlg-main', 'it-dlg-main', 'file:///tmp/kb-reviews-dlg-fake', 'ready', 'ready' FROM products WHERE slug='it-dlg-p'
      ON CONFLICT DO NOTHING`);
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-dlg-main'`))[0].id;
    // 白名单：a/b/c/d/e/z/k 在内，x 不在
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, uid FROM unnest($2::int[]) AS uid ON CONFLICT DO NOTHING`,
      [projectId, [U.A, U.B, U.C, U.D, U.E, U.Z, U.K].map((u) => id[u])],
    );

    for (const rev of [101, 102, 103, 104]) {
      await ds.query(
        `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
         VALUES ($1, $2, 'alice', now(), $3, $4) ON CONFLICT (project_id, revision) DO NOTHING`,
        [projectId, rev, `it-dlg r${rev}`, JSON.stringify(['src/a.c'])],
      );
    }

    await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]);
    const insertReview = async (
      revision: number,
      assignees: number[],
      status: 'pending' | 'approved',
    ): Promise<number> => {
      const rows = (await ds.query(
        `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state, decided_at, decided_by)
         VALUES ($1,$2,$3,$4,$4,'pending',$5,$6) RETURNING id`,
        [projectId, revision, status, assignees, status === 'approved' ? DECIDED_AT : null, status === 'approved' ? id[U.A] : null],
      )) as Array<{ id: number }>;
      return rows[0].id;
    };
    ID101 = await insertReview(101, [id[U.A]], 'pending');
    ID102 = await insertReview(102, [id[U.A], id[U.B]], 'pending');
    ID103 = await insertReview(103, [id[U.A]], 'approved');
    ID104 = await insertReview(104, [id[U.A]], 'pending');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      // 两条注入缝换成记录器：转派通知 / 终态撤销超时任务（真实现分别由 notify 队列与 review-timeout 队列绑定）
      .overrideProvider(REVIEW_TIMEOUT_REMOVER)
      .useValue((review: { id: number }) => { timeoutRemoved.push(review.id); })
      .overrideProvider(REVIEW_DELEGATION_NOTIFIER)
      .useValue((n: DelegationNotice) => { notices.push(n); })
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
    for (const u of [U.A, U.B, U.C, U.D, U.E, U.X, U.K, U.ADMIN]) cookieByUser.set(u, await login(u));
  }, 180_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]).catch(() => undefined);   // 级联清 review_delegations
    await ds?.query(`DELETE FROM projects WHERE slug='it-dlg-main'`).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-dlg-p'`).catch(() => undefined);
    await ds?.query(
      `DELETE FROM users WHERE username IN ('it-dlg-a','it-dlg-b','it-dlg-c','it-dlg-d','it-dlg-e','it-dlg-x','it-dlg-z','it-dlg-k','it-dlg-admin')`,
    ).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
    await ds?.destroy();
  });

  beforeEach(async () => {
    timeoutRemoved.length = 0;
    notices.length = 0;
    const ids = allIds();
    await ds.query(`DELETE FROM review_delegations WHERE review_id = ANY($1)`, [ids]);
    await ds.query(`DELETE FROM review_verdicts WHERE review_id = ANY($1)`, [ids]);
    await ds.query(`DELETE FROM review_comments WHERE review_id = ANY($1)`, [ids]);
    const reset = (rid: number, assignees: number[]) =>
      ds.query(`UPDATE reviews SET status='pending', decided_by=NULL, decided_at=NULL, ai_state='pending', assignee_ids=$2 WHERE id=$1`, [rid, assignees]);
    await reset(ID101, [id[U.A]]);
    await reset(ID102, [id[U.A], id[U.B]]);
    await reset(ID104, [id[U.A]]);
    await ds.query(`UPDATE reviews SET status='approved', decided_by=$2, decided_at=$3, ai_state='pending', assignee_ids=$4 WHERE id=$1`,
      [ID103, id[U.A], DECIDED_AT, [id[U.A]]]);
    // 白名单复位（「移出白名单仍可见」用例会删掉 c）
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, uid FROM unnest($2::int[]) AS uid ON CONFLICT DO NOTHING`,
      [projectId, [U.A, U.B, U.C, U.D, U.E, U.Z, U.K].map((u) => id[u])],
    );
  });

  const req = () => request(app.getHttpServer());
  const ck = (u: string): string => {
    const c = cookieByUser.get(u);
    if (!c) throw new Error(`cookie 未登录：${u}`);
    return c;
  };
  const delegate = (rid: number, target: string | number, as: string = U.A) =>
    req().post(`/reviews/${rid}/delegate`).set('cookie', ck(as)).send({ userId: typeof target === 'string' ? id[target] : target });
  const candidates = (rid: number, as: string = U.A, q?: string) =>
    req().get(`/reviews/${rid}/delegation-candidates`).set('cookie', ck(as)).query(q === undefined ? {} : { q });
  const detail = (rid: number, as: string) => req().get(`/reviews/${rid}`).set('cookie', ck(as));
  const transition = (rid: number, as: string, to: 'approved' | 'rejected' = 'approved') =>
    req().post(`/reviews/${rid}/transition`).set('cookie', ck(as)).send({ to });
  const assigneesOf = async (rid: number): Promise<number[]> =>
    (await ds.query(`SELECT assignee_ids FROM reviews WHERE id=$1`, [rid]))[0].assignee_ids as number[];
  const delegationsOf = async (rid: number): Promise<Array<{ from_user_id: number; to_user_id: number }>> =>
    (await ds.query(`SELECT from_user_id, to_user_id FROM review_delegations WHERE review_id=$1 ORDER BY id`, [rid])) as Array<{ from_user_id: number; to_user_id: number }>;
  const listIds = async (as: string, extra: Record<string, unknown> = {}): Promise<number[]> => {
    const r = await req().get('/reviews').set('cookie', ck(as)).query({ projectId, ...extra });
    expect(r.status).toBe(200);
    return (r.body.items as Array<{ id: number }>).map((i) => i.id);
  };
  const syncEventsCount = async (): Promise<number> =>
    ((await ds.query(`SELECT count(*)::int AS n FROM sync_events WHERE project_id=$1`, [projectId])) as Array<{ n: number }>)[0].n;

  it('① a → c 成功：名单原位替换、独立记录、通知恰一次、不撤超时任务、状态不变', async () => {
    const before = await syncEventsCount();
    const r = await delegate(ID101, U.C);
    expect(r.status).toBe(200);
    expect((r.body.assignees as Array<{ id: number }>).map((a) => a.id)).toEqual([id[U.C]]);
    expect(r.body.review.status).toBe('pending');
    expect(await assigneesOf(ID101)).toEqual([id[U.C]]);
    expect(await delegationsOf(ID101)).toEqual([{ from_user_id: id[U.A], to_user_id: id[U.C] }]);
    expect(notices).toEqual([{
      reviewId: ID101, projectId, revision: 101, projectName: 'it-dlg-main', fromUserId: id[U.A], toUserId: id[U.C],
    }]);
    expect(timeoutRemoved).toEqual([]);                        // 转派不是终态：预排的超时提醒/升级原样沿用
    expect(await syncEventsCount()).toBe(before);              // 绝不写项目可见的时间线
  });

  it('② 非当前评审人 403「仅被指派评审人可操作」：同项目成员 b、超级管理员同文案；无项目权限的 x 是 404「项目不存在」', async () => {
    for (const as of [U.B, U.E, U.ADMIN]) {
      const r = await delegate(ID101, U.C, as);
      expect(r.status).toBe(403);
      expect(r.body.message).toBe('仅被指派评审人可操作');
    }
    const x = await delegate(ID101, U.C, U.X);
    expect(x.status).toBe(404);
    expect(x.body.message).toBe('项目不存在');
    expect(await assigneesOf(ID101)).toEqual([id[U.A]]);
    expect(await delegationsOf(ID101)).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('③ 已表态 409「已表态过，不可转派」：a 在 r102 投过票后不能再把自己换掉', async () => {
    expect((await transition(ID102, U.A)).status).toBe(200);    // → reviewing
    const r = await delegate(ID102, U.C);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe('已表态过，不可转派');
    expect(await assigneesOf(ID102)).toEqual([id[U.A], id[U.B]]);
    expect(notices).toEqual([]);
  });

  it('④ 终态 409「状态不允许该流转」（对任何人同文案，名单不动）', async () => {
    for (const as of [U.A, U.B, U.ADMIN]) {
      const r = await delegate(ID103, U.C, as);
      expect(r.status).toBe(409);
      expect(r.body.message).toBe('状态不允许该流转');
    }
    expect(await assigneesOf(ID103)).toEqual([id[U.A]]);
  });

  it('⑤ 目标非法全部 400：停用 z / 无项目权限 x / 自己 / 已在名单 b / customizer k / 不存在', async () => {
    const cases: Array<[string | number, string]> = [
      [U.A, '不能转派给自己'],
      [U.B, '该用户已是当前评审人'],
      [MISSING_ID, '目标用户不存在'],
      [U.Z, '目标用户已停用'],
      [U.K, '该用户不可作为转派目标'],
      [U.X, '目标用户无该项目访问权限'],
    ];
    for (const [target, message] of cases) {
      const r = await delegate(ID102, target);
      expect(r.status, `${target} → ${message}`).toBe(400);
      expect(r.body.message).toBe(message);
    }
    expect(await assigneesOf(ID102)).toEqual([id[U.A], id[U.B]]);
    expect(await delegationsOf(ID102)).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('⑥ 请求面收口：userId 非法 400、未登录 401；body 里的 fromUserId/role 被剥掉（转派人只来自 session）', async () => {
    // ValidationPipe 对 body DTO 的失败回的是字符串数组（与 query DTO 的单字符串不同形）
    expect((await delegate(ID101, 0)).body.message).toEqual(['userId 必须是正整数']);
    const missing = await req().post(`/reviews/${ID101}/delegate`).set('cookie', ck(U.A)).send({});
    expect(missing.status).toBe(400);
    const anon = await req().post(`/reviews/${ID101}/delegate`).send({ userId: id[U.C] });
    expect(anon.status).toBe(401);
    const forged = await req().post(`/reviews/${ID101}/delegate`).set('cookie', ck(U.A))
      .send({ userId: id[U.C], fromUserId: id[U.B], role: 'admin' });
    expect(forged.status).toBe(200);
    expect(await delegationsOf(ID101)).toEqual([{ from_user_id: id[U.A], to_user_id: id[U.C] }]);
    expect(notices[0].fromUserId).toBe(id[U.A]);
  });

  it('⑦ 转派后对非参与人不可见：同项目成员 b/e 在全部评审读面与写面都只拿到 404「项目不存在」', async () => {
    expect((await delegate(ID101, U.C)).status).toBe(200);
    for (const as of [U.B, U.E]) {
      const calls: Array<[string, unknown]> = [
        ['GET', await detail(ID101, as)],
        ['GET', await req().get(`/reviews/${ID101}/comments`).set('cookie', ck(as))],
        ['POST', await req().post(`/reviews/${ID101}/comments`).set('cookie', ck(as)).send({ body: '看不见还写' })],
        ['PATCH', await req().patch(`/reviews/${ID101}/comments/1`).set('cookie', ck(as)).send({ body: 'x' })],
        ['DELETE', await req().delete(`/reviews/${ID101}/comments/1`).set('cookie', ck(as))],
        ['GET', await req().get(`/reviews/${ID101}/diff`).set('cookie', ck(as))],
        ['GET', await req().get(`/reviews/${ID101}/files`).set('cookie', ck(as))],
        ['GET', await req().get(`/reviews/${ID101}/file-diff`).set('cookie', ck(as)).query({ path: 'src/a.c' })],
        ['POST', await transition(ID101, as)],
        ['POST', await req().post(`/reviews/${ID101}/ai-review`).set('cookie', ck(as)).send({ engine: 'llm-rag' })],
        ['GET', await candidates(ID101, as)],
        ['POST', await delegate(ID101, U.D, as)],
      ];
      for (const [method, r] of calls) {
        expect(r.status, `${method} ${as}`).toBe(404);
        expect(r.body.message, `${method} ${as}`).toBe('项目不存在');
      }
      // 列表：r101 不出现，未转派的 r102/r104 与终态 r103 照旧
      const ids = await listIds(as);
      expect(ids).not.toContain(ID101);
      expect(ids).toEqual(expect.arrayContaining([ID102, ID103, ID104]));
      // 评论没有被非参与人写进去
      const n = (await ds.query(`SELECT count(*)::int AS n FROM review_comments WHERE review_id=$1`, [ID101]))[0].n;
      expect(n).toBe(0);
    }
  });

  it('⑧ 参与人可见：转派人 a（已不在名单）、被转派人 c、超级管理员都能打开；a 可评论但无表决权、不能再转派', async () => {
    expect((await delegate(ID101, U.C)).status).toBe(200);
    for (const as of [U.A, U.C, U.ADMIN]) {
      const r = await detail(ID101, as);
      expect(r.status, as).toBe(200);
      expect((r.body.assignees as Array<{ id: number }>).map((a) => a.id)).toEqual([id[U.C]]);
    }
    const comment = await req().post(`/reviews/${ID101}/comments`).set('cookie', ck(U.A)).send({ body: '我转给 c 了，补充一点背景' });
    expect(comment.status).toBe(201);
    expect((await transition(ID101, U.A)).status).toBe(403);
    expect((await delegate(ID101, U.D, U.A)).status).toBe(403);
    // 列表与「待我评审」：a/c/admin 看得到 r101
    for (const as of [U.A, U.C, U.ADMIN]) expect(await listIds(as)).toContain(ID101);
    expect(await listIds(U.C, { mine: true })).toContain(ID101);
    expect(await listIds(U.A, { mine: true })).not.toContain(ID101);
  });

  it('⑨ 多评审人原位替换 [a,b] → [c,b]：b 的表决权与位置不动，b/c 仍可逐人表态直到全票', async () => {
    const r = await delegate(ID102, U.C);
    expect(r.status).toBe(200);
    expect(await assigneesOf(ID102)).toEqual([id[U.C], id[U.B]]);
    expect((await transition(ID102, U.B)).status).toBe(200);    // b 首票 → reviewing
    const last = await transition(ID102, U.C);                   // c 末票 → approved
    expect(last.status).toBe(200);
    expect(last.body.status).toBe('approved');
    expect(last.body.decidedBy).toBe(id[U.C]);
    expect(timeoutRemoved).toEqual([ID102]);                     // 终态副作用恰好一次（转派本身不触发）
  });

  it('⑩ 链式 a → c → d：两条记录、通知两次；历任转派人 a/c 与当前评审人 d 可见，b/e 不可见；d 单人定稿', async () => {
    expect((await delegate(ID101, U.C)).status).toBe(200);
    expect((await delegate(ID101, U.D, U.C)).status).toBe(200);
    expect(await assigneesOf(ID101)).toEqual([id[U.D]]);
    expect(await delegationsOf(ID101)).toEqual([
      { from_user_id: id[U.A], to_user_id: id[U.C] },
      { from_user_id: id[U.C], to_user_id: id[U.D] },
    ]);
    expect(notices.map((n) => [n.fromUserId, n.toUserId])).toEqual([[id[U.A], id[U.C]], [id[U.C], id[U.D]]]);
    for (const as of [U.A, U.C, U.D, U.ADMIN]) expect((await detail(ID101, as)).status, as).toBe(200);
    for (const as of [U.B, U.E]) expect((await detail(ID101, as)).status, as).toBe(404);
    const final = await transition(ID101, U.D);
    expect(final.status).toBe(200);
    expect(final.body.status).toBe('approved');
  });

  it('⑪ 被转派人事后被移出项目白名单：评审读面与表决仍可用（参与关系独立于白名单），列表仍能找到', async () => {
    expect((await delegate(ID101, U.C)).status).toBe(200);
    await ds.query(`DELETE FROM project_user_access WHERE project_id=$1 AND user_id=$2`, [projectId, id[U.C]]);
    expect((await detail(ID101, U.C)).status).toBe(200);
    expect(await listIds(U.C, { mine: true })).toContain(ID101);
    const final = await transition(ID101, U.C);
    expect(final.status).toBe(200);
    expect(final.body.status).toBe('approved');
    // 项目级读面仍按白名单：c 打不开项目历史页（这是项目可见性，不是评审可见性）
    const commits = await req().get(`/projects/${projectId}/commits`).set('cookie', ck(U.C));
    expect(commits.status).toBe(404);
  });

  it('⑫ 未转派评审行为不变：同项目成员 b 可看可评论（表决仍 403）、无项目权限 x 404', async () => {
    expect((await detail(ID104, U.B)).status).toBe(200);
    const c = await req().post(`/reviews/${ID104}/comments`).set('cookie', ck(U.B)).send({ body: '顺路看看' });
    expect(c.status).toBe(201);
    expect((await transition(ID104, U.B)).status).toBe(403);
    expect((await transition(ID104, U.B, 'rejected')).body.message).toBe('仅被指派评审人可操作');
    const x = await detail(ID104, U.X);
    expect(x.status).toBe(404);
    expect(x.body.message).toBe('项目不存在');
    expect(await listIds(U.B)).toContain(ID104);
    expect(await listIds(U.X)).not.toContain(ID104);
  });

  it('⑬ 转派候选：可访问项目的用户（含 admin），排除自己/当前名单/停用/无权限/customizer；非评审人 403、终态 409、不存在 404', async () => {
    const r = await candidates(ID102);
    expect(r.status).toBe(200);
    const got = (r.body as Array<{ id: number }>).map((u) => u.id);
    expect(got).toEqual(expect.arrayContaining([id[U.C], id[U.D], id[U.E], id[U.ADMIN]]));
    for (const excluded of [U.A, U.B, U.X, U.Z, U.K]) expect(got, excluded).not.toContain(id[excluded]);
    expect(r.body[0]).toEqual({ id: expect.any(Number), username: expect.any(String) });   // 只有 id/username
    expect((await candidates(ID102, U.A, 'it-dlg-c')).body.map((u: { id: number }) => u.id)).toEqual([id[U.C]]);
    expect((await candidates(ID101, U.A, '  ')).body.length).toBeGreaterThan(0);       // 空白关键字 = 不过滤
    expect((await candidates(ID101, U.A, 'no-such-user')).body).toEqual([]);
    for (const as of [U.B, U.ADMIN]) {
      const denied = await candidates(ID101, as);
      expect(denied.status, as).toBe(403);
      expect(denied.body.message).toBe('仅被指派评审人可操作');
    }
    const terminal = await candidates(ID103);
    expect(terminal.status).toBe(409);
    expect(terminal.body.message).toBe('状态不允许该流转');
    const missing = await candidates(MISSING_ID);
    expect(missing.status).toBe(404);
    expect(missing.body.message).toBe('评审不存在');
    // 转派后：非参与人 b 404「项目不存在」，新评审人 c 200
    expect((await delegate(ID101, U.C)).status).toBe(200);
    expect((await candidates(ID101, U.B)).body.message).toBe('项目不存在');
    expect((await candidates(ID101, U.C)).status).toBe(200);
  });

  it('⑭ 历史页：转派后非参与人 b 看到的 r101 行与「未加入评审」同形（reviewId=null），a/c/admin 照常拿到 reviewId', async () => {
    const commitsOf = async (as: string): Promise<Record<number, number | null>> => {
      const r = await req().get(`/projects/${projectId}/commits`).set('cookie', ck(as));
      expect(r.status).toBe(200);
      return Object.fromEntries((r.body.items as Array<{ revision: number; reviewId: number | null }>).map((i) => [i.revision, i.reviewId]));
    };
    expect((await commitsOf(U.B))[101]).toBe(ID101);            // 转派前：项目可见即 reviewId 可见
    expect((await delegate(ID101, U.C)).status).toBe(200);
    expect((await commitsOf(U.B))[101]).toBeNull();
    expect((await commitsOf(U.E))[101]).toBeNull();
    for (const as of [U.A, U.C, U.ADMIN]) expect((await commitsOf(as))[101], as).toBe(ID101);
    expect((await commitsOf(U.B))[104]).toBe(ID104);            // 未转派评审不受影响
  });

  it('⑮ 历史页「加入评审」：非参与人 b 对已存在的转派评审拿到 202（不回 reviewId、不入队），参与人 a/c 拿到 200 existed', async () => {
    expect((await delegate(ID101, U.C)).status).toBe(200);
    const b = await req().post(`/projects/${projectId}/commits/101/review`).set('cookie', ck(U.B));
    expect(b.status).toBe(202);
    expect(b.body).toEqual({ queued: true, reason: expect.any(String) });
    expect(JSON.stringify(b.body)).not.toContain(String(ID101));
    for (const as of [U.A, U.C]) {
      const r = await req().post(`/projects/${projectId}/commits/101/review`).set('cookie', ck(as));
      expect(r.status, as).toBe(200);
      expect(r.body).toEqual({ reviewId: ID101, existed: true });
    }
    expect(await ds.query(`SELECT 1 FROM review_delegations WHERE review_id=$1`, [ID101])).toHaveLength(1);
  });

  it('⑯ 并发双击：同一评审人同时转给 c 与 d → 恰一 200 一 403，名单与记录各恰一', async () => {
    const [a, b] = await Promise.all([delegate(ID101, U.C), delegate(ID101, U.D)]);
    expect([a.status, b.status].sort()).toEqual([200, 403]);
    const assignees = await assigneesOf(ID101);
    expect(assignees).toHaveLength(1);
    expect([id[U.C], id[U.D]]).toContain(assignees[0]);
    expect(await delegationsOf(ID101)).toHaveLength(1);
    expect(notices).toHaveLength(1);
  });
});
