import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SESSION_TTL_MS } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * REST 拦截矩阵（group-project-access Task 9，design §9「新增路由默认无防线」的对冲）：
 * 逐端点族 × {user 未授权 404 同形 / 名单成员放行 / admin 全量}。
 *
 * 前缀 it-pmx-：夹具自建自清（users/项目/产品按前缀删；评审/会话/名单随项目级联删）。
 * 夹具在 Task 3/5 的 DB 行之外多两样（均为让简报的「search u1 → 200」成立所必需，实测依据：
 * `codegraph query` 对无索引目录 exit 1 → SearchService 冒 500）：
 *  - mkdtemp 临时工作目录 + `codegraph init` 真实微型索引（不写 products/，经
 *    KB_PRODUCTS_ROOT 挂载——workdirOf 实时读 env，browse.int.spec 同款先例）；
 *  - 项目行 index_status='ready' 与该索引一致。
 */
d('项目访问拦截矩阵（集成）：逐端点族 × 未授权 404 同形 / 成员放行 / admin 全量', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let user1Cookie: string; // 在名单
  let user2Cookie: string; // 不在名单
  let pid: number;
  let reviewId: number;
  // 夹具临时目录在 beforeAll 内创建（vitest 2.1.9 跳过套件的 describe 体仍会执行——
  // browse.int.spec 同款防孤儿目录约定）；afterAll 在 beforeAll 失败时仍会执行，故 rmSync 判空。
  let fixtureRoot = '';

  const req = () => request(app.getHttpServer());
  const login = async (u: string, p: string): Promise<string> =>
    (await req().post('/auth/login').send({ username: u, password: p })).headers['set-cookie'][0].split(';')[0];

  beforeAll(async () => {
    // 物理工作副本（tmp，绝不写 products/）：一个微型 C 文件 + 真实 codegraph 索引
    fixtureRoot = mkdtempSync(join(tmpdir(), 'kb-pmx-'));
    const fixtureWd = join(fixtureRoot, 'it-pmx-p', 'it-pmx-proj');   // 与 workdirOf 的 <root>/<产品>/<项目> 拼接一致
    mkdirSync(fixtureWd, { recursive: true });
    writeFileSync(join(fixtureWd, 'pmx.c'), 'int pmx_helper(void) { return 1; }\nint main(void) { return pmx_helper(); }\n');
    await promisify(execFile)('codegraph', ['init', fixtureWd], { timeout: 60_000 });

    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 9).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    process.env.KB_PRODUCTS_ROOT = fixtureRoot;
    const { loadPlatformConfig } = await import('@kb/shared');
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const bcryptMod = (await import('bcryptjs')).default;
    const hash = await bcryptMod.hash('pw-pmx', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-pmx-admin', $1, 'admin'), ('it-pmx-u1', $1, 'user'), ('it-pmx-u2', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash],
    );
    const ids = (await ds.query(
      `SELECT id, username FROM users WHERE username IN ('it-pmx-admin','it-pmx-u1','it-pmx-u2')`,
    )) as Array<{ id: number; username: string }>;
    const idOf = (u: string) => Number(ids.find((r) => r.username === u)!.id);

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-pmx-p', '拦截矩阵产品') ON CONFLICT DO NOTHING`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-pmx-proj', '拦截矩阵项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-pmx-p'
       ON CONFLICT DO NOTHING`,
    );
    const projs = (await ds.query(
      `SELECT p.id FROM projects p JOIN products pr ON pr.id=p.product_id WHERE pr.slug='it-pmx-p' AND p.slug='it-pmx-proj'`,
    )) as Array<{ id: number }>;
    pid = Number(projs[0].id);
    // 名单只给 u1
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [pid, idOf('it-pmx-u1')],
    );

    // 评审行（assignee 为空：u1 transition → 403「仅被指派评审人可操作」，非泄露形态）
    const rev = (await ds.query(
      `INSERT INTO reviews (project_id, revision, status, assignee_ids) VALUES ($1, 1, 'pending', '{}') RETURNING id`,
      [pid],
    )) as Array<{ id: number }>;
    reviewId = Number(rev[0].id);

    // qa 会话：u1 一条（直接 INSERT）
    await ds.query(
      `INSERT INTO qa_sessions (user_id, project_id, title) VALUES ($1, $2, 'x') RETURNING id`,
      [idOf('it-pmx-u1'), pid],
    );

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new (await import('@nestjs/common')).ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
      cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    adminCookie = await login('it-pmx-admin', 'pw-pmx');
    user1Cookie = await login('it-pmx-u1', 'pw-pmx');
    user2Cookie = await login('it-pmx-u2', 'pw-pmx');
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM users WHERE username LIKE 'it-pmx-%'`).catch(() => undefined);
    await ds?.query(
      `DELETE FROM projects p USING products pr WHERE p.product_id=pr.id AND pr.slug='it-pmx-p'`,
    ).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-pmx-p'`).catch(() => undefined);
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
    delete process.env.KB_PRODUCTS_ROOT;   // --no-file-parallelism 串行复用进程，env 不得泄漏给后续 spec
    await app?.close();
    await ds?.destroy();
  });

  /**
   * u2（未授权）404 的**全部**两种合法精确包络（逐字白名单，禁 objectContaining/通配）：
   *  - A `{statusCode, message}`：ProjectAccessGuard / assertReviewVisible 抛
   *    HttpException('项目不存在', 404)——字符串 response 由 Nest BaseExceptionFilter 包一层 statusCode；
   *  - B `{statusCode, message, error}`：QaSessionService.create 抛 NotFoundException('项目不存在')——
   *    createBody 额外带 error:'Not Found'。
   * 与 ProjectsService.get 的既有语义 404（projects.service.ts:160 同款字符串 HttpException）同形。
   * 简报原字面 `toEqual({ message: '项目不存在' })` 与上述真实包络都不相等（首跑 20 红，
   * 全部红在本字面、无一行行为失败）——按精确包络白名单收口，message 仍逐字、形状仍全锁。
   */
  const NOT_FOUND_SAME_SHAPES = [
    { statusCode: 404, message: '项目不存在' },
    { statusCode: 404, message: '项目不存在', error: 'Not Found' },
  ];

  /** 断言器：u2（未授权）必须得到与「项目不存在」逐字一致的 404；u1（成员）不得得到该同形 404 */
  const assertFace = async (doReq: (cookie: string) => request.Test) => {
    const r2 = await doReq(user2Cookie);
    expect(`${doReq.name}: ${r2.status}`).toBe(`${doReq.name}: 404`);
    expect(NOT_FOUND_SAME_SHAPES).toContainEqual(r2.body);
    const r1 = await doReq(user1Cookie);
    expect(!(r1.status === 404 && r1.body?.message === '项目不存在')).toBe(true);
    const ra = await doReq(adminCookie);
    expect(!(ra.status === 404 && ra.body?.message === '项目不存在')).toBe(true);
  };

  it.each([
    ['GET /projects/:id', (c: string) => req().get(`/projects/${pid}`).set('Cookie', c)],
    ['GET :id/commits', (c: string) => req().get(`/projects/${pid}/commits`).set('Cookie', c)],
    ['GET :id/commits/:rev/diff', (c: string) => req().get(`/projects/${pid}/commits/1/diff`).set('Cookie', c)],
    ['GET :id/compare', (c: string) => req().get(`/projects/${pid}/compare?from=1&to=2`).set('Cookie', c)],
    ['POST :id/commits/:rev/review', (c: string) => req().post(`/projects/${pid}/commits/1/review`).set('Cookie', c)],
    ['GET :id/search', (c: string) => req().get(`/projects/${pid}/search?q=x`).set('Cookie', c)],
    ['GET :id/symbols/:name/callers', (c: string) => req().get(`/projects/${pid}/symbols/main/callers`).set('Cookie', c)],
    ['GET :id/symbols/:name/callees', (c: string) => req().get(`/projects/${pid}/symbols/main/callees`).set('Cookie', c)],
    ['GET :id/tree', (c: string) => req().get(`/projects/${pid}/tree`).set('Cookie', c)],
    ['GET :id/file', (c: string) => req().get(`/projects/${pid}/file?path=x.c`).set('Cookie', c)],
    ['GET :id/commits/:rev/impact', (c: string) => req().get(`/projects/${pid}/commits/1/impact`).set('Cookie', c)],
    ['POST projects/:id/qa', (c: string) => req().post(`/projects/${pid}/qa`).set('Cookie', c).send({ sessionId: 1, question: 'x' })],
    ['GET /reviews/:id', (c: string) => req().get(`/reviews/${reviewId}`).set('Cookie', c)],
    ['GET /reviews/:id/comments', (c: string) => req().get(`/reviews/${reviewId}/comments`).set('Cookie', c)],
    ['POST /reviews/:id/comments', (c: string) => req().post(`/reviews/${reviewId}/comments`).set('Cookie', c).send({ body: 'x' })],
    ['GET /reviews/:id/diff', (c: string) => req().get(`/reviews/${reviewId}/diff`).set('Cookie', c)],
    ['GET /reviews/:id/files', (c: string) => req().get(`/reviews/${reviewId}/files`).set('Cookie', c)],
    ['POST /reviews/:id/transition', (c: string) => req().post(`/reviews/${reviewId}/transition`).set('Cookie', c).send({ to: 'reviewing' })],
    ['POST /qa/sessions', (c: string) => req().post('/qa/sessions').set('Cookie', c).send({ projectId: pid })],
  ] as Array<[string, (c: string) => request.Test]>)('%s：u2 404 同形 / u1 与 admin 放行', async (_name, doReq) => {
    await assertFace(doReq);
  });

  it('GET /projects/:id：u1 成员 → 200 且 body.slug 正确', async () => {
    const r = await req().get(`/projects/${pid}`).set('Cookie', user1Cookie);
    expect(r.status).toBe(200);
    expect((r.body as { slug: string }).slug).toBe('it-pmx-proj');
  });

  it('GET :id/search：u1 成员 → 200（空结果合法，索引库缺省时回空命中）', async () => {
    const r = await req().get(`/projects/${pid}/search?q=x`).set('Cookie', user1Cookie);
    expect(r.status).toBe(200);
  });

  /**
   * 简报原题「u1/u2/admin 一律守卫内 404 同形」中的 admin 半句与已复审实现相悖：
   * 守卫对 admin 在解析 id **之前**短路（access.guard.ts:26，硬约束 3「admin 直接放行且不查库」，
   * 单测 access.guard.spec.ts 只对 user 角色断言非整数 404）——admin 的非整数 id 必然落到
   * ParseIntPipe 的 Nest 标准校验包络 400（实测首跑取证）。此处按已复审契约钉住分工：
   * user 侧（防枚举的主体）先于管道 404 同形；admin 400 也一并锁死，防守卫重排悄悄改语义。
   * 附断（实现者指示采纳的建议）：未授权 id 与真不存在 id 响应完全同形（status+body deep equal）。
   */
  it('id 非整数（如 /projects/abc）→ user 一律守卫内 404 同形（先于 ParseIntPipe）；admin 短路后由管道 400', async () => {
    for (const c of [user1Cookie, user2Cookie]) {
      const r = await req().get('/projects/abc').set('Cookie', c);
      expect(r.status).toBe(404);
      expect(r.body).toEqual({ statusCode: 404, message: '项目不存在' });
    }
    const ra = await req().get('/projects/abc').set('Cookie', adminCookie);
    expect(ra.status).toBe(400);
    expect(ra.body).toEqual({
      message: 'Validation failed (numeric string is expected)', error: 'Bad Request', statusCode: 400,
    });
    const unauth = await req().get(`/projects/${pid}`).set('Cookie', user2Cookie);
    const missing = await req().get('/projects/99999999').set('Cookie', user2Cookie);
    expect([missing.status, missing.body]).toEqual([unauth.status, unauth.body]);
  });
});
