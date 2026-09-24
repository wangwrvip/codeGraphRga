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

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * 三账号评审人设置集成矩阵（task 2.3，multi-reviewer-consensus 验收）。
 *
 * 三账号 × 三动作 × 两道横切面，全部是对**已交付能力**的验收（本文件无生产码对应物）：
 * - task 2.1：review-routes GET/PUT 对名单内项目管理员开放（方法级 @Roles('admin','user') +
 *   ProjectAccessGuard），replace 写 kind='review-routes' 审计（detail 白名单）；
 * - task 2.2：PATCH defaultReviewerIds 实变时事务外 Safe 同步订阅（owns=true 插空 pattern 订阅+映射）。
 *
 * 纪律：本矩阵**到达即应绿**；任何一格变红 = 2.1/2.2 存在回归——先修被测实现，
 * **不得**为凑绿放宽断言（尤其 ③ 的 toStrictEqual 同形与 ① 的审计行数）。
 */
d('三账号评审人设置集成矩阵（admin / 项目管理员 / 名单外）', () => {
  let tmp: string;
  let app: INestApplication;
  let ds: DataSource;
  let projectId: number;        // it-mrc-main
  let missingProjectId: number; // it-mrc-nope：建后即删的「项目不存在」基准 id
  let rvaId: number;            // 路由评审人 A
  let rvbId: number;            // 路由评审人 B
  let adminCk: string;
  let mgrCk: string;
  let outCk: string;

  const putRoutes = (ck: string, routes: unknown) =>
    request(app.getHttpServer()).put(`/admin/projects/${projectId}/review-routes`).set('cookie', ck).send({ routes });
  const getRoutes = (ck: string) =>
    request(app.getHttpServer()).get(`/admin/projects/${projectId}/review-routes`).set('cookie', ck);
  const patchList = (ck: string, body: Record<string, unknown>, pid = projectId) =>
    request(app.getHttpServer()).patch(`/admin/projects/${pid}`).set('cookie', ck).send(body);

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-mrc-matrix-'));
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp; // 保险：本任务不碰 svn，也绝不写真实 products/
    process.env.KB_MASTER_KEY = Buffer.alloc(32, 14).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const hash = await bcrypt.hash('pw12', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-mrc-admin', $1, 'admin'), ('it-mrc-mgr', $1, 'user'), ('it-mrc-out', $1, 'user'),
        ('it-mrc-rva', $1, 'user'), ('it-mrc-rvb', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
      [hash],
    );
    const idOf = async (username: string): Promise<number> =>
      (await ds.query(`SELECT id FROM users WHERE username=$1`, [username]))[0].id;
    rvaId = await idOf('it-mrc-rva');
    rvbId = await idOf('it-mrc-rvb');

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-mrc-mx-p', '评审人设置矩阵产品') ON CONFLICT DO NOTHING`);
    // slug 'it-mrc-main' 与 reviews-state.int.spec.ts 共用：test:int 串行执行，先删后建即可隔离
    await ds.query(`DELETE FROM projects WHERE slug IN ('it-mrc-main', 'it-mrc-nope')`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-mrc-main', '评审人设置矩阵主项目', 'file:///nonexistent', 'ready', 'ready'
       FROM products WHERE slug='it-mrc-mx-p'`,
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-mrc-main'`))[0].id;

    // 项目管理员：mgr 进名单（方法级开放面的内层语义回到 200）；out 有意不进——③ 的 404 主角
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username='it-mrc-mgr' ON CONFLICT DO NOTHING`,
      [projectId],
    );

    // ① 的审计 diff 基准：一条 legacy 规则，admin 首次 PUT 整体替换掉它（removed 里必须出现它）
    await ds.query(
      `INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1, 'legacy/**', $2, 10)`,
      [projectId, [rvaId]],
    );

    // ③ 的「项目不存在」基准：先建后删，拿一个 int4 范围内、但现在不存在的 id
    // （PG 序列不复用已删 id，本文件的测试窗口内也没有任何夹具会重新占用它）
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-mrc-nope', '不存在基准项目', 'file:///nonexistent', 'ready', 'ready'
       FROM products WHERE slug='it-mrc-mx-p'`,
    );
    missingProjectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-mrc-nope'`))[0].id;
    await ds.query(`DELETE FROM projects WHERE slug='it-mrc-nope'`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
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
    adminCk = await login('it-mrc-admin');
    mgrCk = await login('it-mrc-mgr');
    outCk = await login('it-mrc-out');
  }, 180_000);

  afterAll(async () => {
    if (ds) {
      // reviewer_subscription_links.user_id 外键无级联：必须先清映射，再删用户
      await ds.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug IN ('it-mrc-main', 'it-mrc-nope')`).catch(() => undefined);
      await ds.query(`DELETE FROM products WHERE slug='it-mrc-mx-p'`).catch(() => undefined);
      await ds.query(
        `DELETE FROM users WHERE username IN ('it-mrc-admin','it-mrc-mgr','it-mrc-out','it-mrc-rva','it-mrc-rvb')`,
      ).catch(() => undefined);
    }
    await ds?.destroy().catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
  });

  beforeEach(async () => {
    // ① 断言审计行数 ⇒ 用例间必须清「本 kind」审计（其余 kind 不属于本矩阵，不动）
    await ds.query(`DELETE FROM sync_events WHERE project_id=$1 AND kind='review-routes'`, [projectId]);
    // 2.2 副作用隔离：映射与空 pattern 订阅（links 先于 subscriptions，与 review-routes 样板同序）
    await ds.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId]);
    // 名单复位到「未配置」：② 的 NULL→[rva] 才是 sameIdSet 意义上的实变
    await ds.query(`UPDATE projects SET default_reviewer_ids=NULL WHERE id=$1`, [projectId]);
  });

  it('① 路由 GET/PUT：admin 与项目管理员同语义，各留一条审计行', async () => {
    expect((await getRoutes(adminCk)).status).toBe(200);
    const putA = await putRoutes(adminCk, [{ pattern: 'app/**', reviewerIds: [rvaId, rvbId], priority: 1 }]);
    expect(putA.status).toBe(200);
    expect(putA.body).toEqual([{ pattern: 'app/**', reviewerIds: [rvaId, rvbId], priority: 1 }]);
    const putM = await putRoutes(mgrCk, [{ pattern: 'driver/**', reviewerIds: [rvbId], priority: 2 }]);
    expect(putM.status).toBe(200);
    expect((await getRoutes(mgrCk)).body).toEqual(putM.body);
    const audits = (await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='review-routes' ORDER BY id`, [projectId],
    )) as Array<{ detail: { actor: { role: string; username: string }; added: unknown[]; removed: unknown[] } }>;
    expect(audits).toHaveLength(2);
    expect(audits[0].detail).toMatchObject({ actor: { role: 'admin', username: 'it-mrc-admin' }, added: [{ pattern: 'app/**' }], removed: [{ pattern: 'legacy/**' }] });
    expect(audits[1].detail).toMatchObject({ actor: { role: 'user', username: 'it-mrc-mgr' }, added: [{ pattern: 'driver/**' }], removed: [{ pattern: 'app/**' }] });
  });

  it('② 名单保存：项目管理员与 admin 落库回显一致，且自动订阅生效', async () => {
    // 5.1 并集口径：名单保存的收敛判定并入现存路由成员——① 留下的路由会让 rvb 也获得订阅。
    // 本用例钉的是「名单面」单面语义，先清路由隔离（与 beforeEach 清 links/subs 同理）。
    await ds.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]);
    const put = await patchList(mgrCk, { defaultReviewerIds: [rvaId] });
    expect(put.status).toBe(200);
    expect(put.body.defaultReviewerIds).toEqual([rvaId]);
    expect(await ds.query(`SELECT user_id FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId]))
      .toEqual([{ user_id: rvaId }]);                       // 自动订阅生效（owns=true 链路）
    expect((await patchList(adminCk, { defaultReviewerIds: [] })).status).toBe(200);
  });

  it('③ 名单外 404 同形 diff 为空：routes GET / routes PUT / 项目 PATCH 三动作', async () => {
    const base = await patchList(adminCk, { watchIntervalSec: 60 }, missingProjectId);   // 404「项目不存在」基准
    expect(base.status).toBe(404);
    const outs = [
      await getRoutes(outCk),
      await putRoutes(outCk, []),
      await patchList(outCk, { defaultReviewerIds: [rvaId] }),
    ];
    for (const r of outs) {
      expect(r.status).toBe(404);
      expect(r.body).toStrictEqual(base.body);              // 与项目不存在逐字节同形
    }
    expect((await ds.query(`SELECT id FROM sync_events WHERE project_id=$1 AND kind='review-routes'`, [projectId]))).toEqual([]);
  });

  it('④ 未登录一律 401', async () => {
    expect((await request(app.getHttpServer()).get(`/admin/projects/${projectId}/review-routes`)).status).toBe(401);
    expect((await request(app.getHttpServer()).put(`/admin/projects/${projectId}/review-routes`).send({ routes: [] })).status).toBe(401);
    expect((await request(app.getHttpServer()).patch(`/admin/projects/${projectId}`).send({})).status).toBe(401);
  });
});
