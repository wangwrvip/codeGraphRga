import 'reflect-metadata';
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';
import { ReviewsModule } from '../src/reviews/reviews.module';
import { ReviewCommentsService } from '../src/reviews/review-comments.service';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 不存在评审的 id：远大于任何 fixture，且是合法整数（不会被 ParseIntPipe 拦成 400） */
const MISSING_ID = 999_999_999;

/**
 * 行级评论 API 与评审详情读取（T14）。三级证据：
 *
 * 1. **REST 面**：评审详情 / 评论读写 / diff 的真实响应形状（superassert 经真实 SessionsGuard）；
 *    diff 走 `svnadmin` 临时仓库，即 `SvnClient.diff` 的真实输出（骨架抄自 history-diff.int.spec.ts）。
 * 2. **服务面**：权限口径与「AI 无状态变更权」在整体服务层上验证。
 *    本用例有意**不 override `REVIEW_TIMEOUT_REMOVER` / `REVIEW_RESULT_NOTIFIER`**：T14 新增的
 *    两个入口在真实 provider 下运行，若它们误调 `transition()`，会去 `ReviewQueues` 碰 Redis——
 *    「status 与 ai_state 不变」的断言于是有了成本，而不只是一句空话。
 * 3. **DB 约束面**：两条 CHECK（锚点同空/同非空、`source='ai'` ⇔ `author_id IS NULL`）是
 *    数据库级保证；用例里直接 INSERT 违规行验证约束真的在，而不只信应用层校验。
 *
 * 越权面：作者 id 只来自 `req.session.userId`（控制器不读 body 里的任何身份字段），
 * 所以「以他人身份评论」的做法是**带上他人 cookie**，而不是往 body 里塞 authorId。
 */
d('行级评论 API 与评审详情（集成，svnadmin 临时仓库）', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'kb-reviews-c-'));
  /** 项目 URL 指向 trunk（与 history-diff 同款：剥离逻辑的前提是 url=项目目录） */
  const repoUrl = (): string => `file://${join(tmp, 'repo', 'trunk')}`;
  let app: INestApplication;
  let ds: DataSource;
  let comments: ReviewCommentsService;
  let raId: number;          // 评审人 A（user 角色，评论作者）
  let rbId: number;          // 评审人 B（user 角色）
  let cookieRa: string;
  let cookieRb: string;
  let projectId: number;
  let pendingId: number;     // status=pending
  let otherId: number;       // 另一条评审（隔离断言用）

  /** 每条评审补齐提交元数据后才建行：详情接口在评审行存在但没有 commits 行时应抛 500（裸 query 返回 undefined 会在控制器里炸） */
  const seedReview = async (revision: number): Promise<number> => {
    await ds.query(`INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
      VALUES ($1,$2,'alice', now(), 'r1 初始导入', $3)`, [projectId, revision, JSON.stringify(['a.txt'])]);
    const rows = await ds.query(
      `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state)
       VALUES ($1,$2,'pending',$3,$3,'pending') RETURNING id`,
      [projectId, revision, [raId]],
    );
    return rows[0].id as number;
  };

  beforeAll(async () => {
    // r1 a.txt=v1 → r2 a.txt=v2（与 history-diff 骨架同形，产出「1 文件 1 hunk」的修改型 diff）。
    //
    // 关键：a.txt 必须在 **r1 就存在**，r2 只做修改。
    //
    // 若 r2 才新建文件，`svn commit <目录>` **不会**把它带上——这是 **SVN 的通用行为**：
    // commit 一个目录时从不自动 `svn add` 未版本化的文件，它被静默跳过、exit 0、不产生 r2
    // （`svn status` 只显示 `?`，但那**不等于** commit 会带上它）。
    // **与「本机配置」无关**：本机 `~/.subversion/config` 的 global-ignores 是
    // `*.o *.d *.lo *.la *.al .libs *.pyc *.pyo __pycache__`，`a.txt` 不匹配其中任何一条。
    // 于是没有 r2，`svn diff -c 2` 报 E160006，被接口统一降级成 503——
    // 那是夹具的错，不是接口的错。**换任何一台机器都会踩**，不要因为换机后不复现就以为它是环境问题。
    mkdirSync(join(tmp, 'seed'), { recursive: true });
    writeFileSync(join(tmp, 'seed', 'a.txt'), 'v1\n');
    execSync(`svnadmin create "${join(tmp, 'repo')}"`);
    execSync(`svn import -q -m "r1 初始导入" "${join(tmp, 'seed')}" "${repoUrl()}/trunk"`);
    execSync(`svn checkout -q "${repoUrl()}/trunk" "${join(tmp, 'co')}"`);
    writeFileSync(join(tmp, 'co', 'a.txt'), 'v2\n');
    execSync(`svn commit -q -m "r2 修改" "${join(tmp, 'co')}"`);
    // 夹具自检：r2 必须真的存在，否则下面所有 diff 断言都会以 503 的形式「假失败」
    const log = execSync(`svn log -q "${repoUrl()}"`).toString();
    if (!/^r2 \|/m.test(log)) throw new Error(`夹具异常：r2 未产生（svn log 输出：${log}）`);

    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 只读铁律：夹具一律 tmpdir，绝不碰真实 products/
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 12).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const hash = await bcrypt.hash('pw13', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES ('it-t14-ra', $1, 'user'), ('it-t14-rb', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash],
    );
    const idOf = async (username: string): Promise<number> =>
      (await ds.query(`SELECT id FROM users WHERE username=$1`, [username]))[0].id;
    raId = await idOf('it-t14-ra');
    rbId = await idOf('it-t14-rb');

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-t14', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-t14-p', '评审详情项目', $1, 'ready', 'ready' FROM products WHERE slug='it-t14'`, [repoUrl()]);
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-t14-p'`))[0].id;

    // group-project-access：评审详情/评论/列表走项目级路由，守卫要求操作 user 在项目名单内——
    // 本 spec 两个 user（it-t14-ra / it-t14-rb）都要能读详情与评论
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username IN ('it-t14-ra', 'it-t14-rb') ON CONFLICT DO NOTHING`,
      [projectId],
    );

    pendingId = await seedReview(2);     // 修订 2 有真实 diff 可用
    otherId = await seedReview(801);     // 另一条评审：断言 GET 的响应体确实按 id 取的是「这一条」

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
      cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();

    // 服务实例从**真实模块**里取：断言的是实际装配的那个服务，不是测试里手搓的副本
    comments = app.select(ReviewsModule).get(ReviewCommentsService);

    const login = async (username: string): Promise<string> => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ username, password: 'pw13' });
      return r.headers['set-cookie'][0].split(';')[0];
    };
    cookieRa = await login('it-t14-ra');
    cookieRb = await login('it-t14-rb');
  }, 180_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]).catch(() => undefined);
    await ds?.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE slug='it-t14-p'`).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username IN ('it-t14-ra','it-t14-rb')`).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    delete process.env.KB_PRODUCTS_ROOT;
    await app?.close();
    await ds?.destroy();
  });

  beforeEach(async () => {
    // 每条用例自带干净起点：评论清空、评审回到 pending、ai_state 回到 pending
    await ds.query(`DELETE FROM review_comments WHERE review_id = ANY($1)`, [[pendingId, otherId]]);
    await ds.query(`UPDATE reviews SET status='pending', ai_state='pending', ai_engine=NULL, ai_error=NULL WHERE id = ANY($1)`,
      [[pendingId, otherId]]);
  });

  const get = (path: string, cookie?: string) => {
    const r = request(app.getHttpServer()).get(path);
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const post = (path: string, body: unknown, cookie?: string) => {
    const r = request(app.getHttpServer()).post(path).send(body as object);
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const patch = (path: string, body: unknown, cookie?: string) => {
    const r = request(app.getHttpServer()).patch(path).send(body as object);
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const del = (path: string, cookie?: string) => {
    const r = request(app.getHttpServer()).delete(path);
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const statusOf = async (id: number): Promise<{ status: string; ai_state: string }> =>
    (await ds.query(`SELECT status, ai_state FROM reviews WHERE id=$1`, [id]))[0];

  it('GET /reviews/:id 返回 review + changedFiles（来自 commits.changed_files）+ impact（未计算为 null）', async () => {
    const r = await get(`/reviews/${pendingId}`, cookieRa);
    expect(r.status).toBe(200);
    expect(r.body.review).toMatchObject({
      id: pendingId, projectId, revision: 2, status: 'pending', assigneeIds: [raId],
      decidedAt: null, decidedBy: null, aiState: 'pending', aiEngine: null, aiError: null,
    });
    expect(r.body.review.createdAt).toBeTruthy();
    expect(r.body.changedFiles).toEqual(['a.txt']);
    // commits.impact 未计算 → null（**不是** /impact 那个合成的 unavailable：详情页要能区分「没算」）
    expect(r.body.impact).toBeNull();
    // review-detail-ux：详情带出本次提交的作者 / 时间 / 说明
    expect(r.body.commit).toEqual({
      author: 'alice', date: expect.any(String), message: 'r1 初始导入',
    });
  });

  it('commits 缺行 → 详情降级（commit null / changedFiles [] / impact null），不 500', async () => {
    const rows = await ds.query(
      `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state)
       VALUES ($1, 999, 'pending', $2, $2, 'pending') RETURNING id`,
      [projectId, [raId]],
    );
    const id = rows[0].id as number;
    try {
      const r = await get(`/reviews/${id}`, cookieRa);
      expect(r.status).toBe(200);
      expect(r.body.commit).toBeNull();
      expect(r.body.changedFiles).toEqual([]);
      expect(r.body.impact).toBeNull();
    } finally {
      await ds.query(`DELETE FROM reviews WHERE id=$1`, [id]);
    }
  });

  it('GET /reviews/:id/diff 返回真实解析后的 DiffFile[]（文件数与 hunk 数）', async () => {
    const r = await get(`/reviews/${pendingId}/diff`, cookieRa);
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(1);
    expect(r.body[0]).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1 });
    expect(r.body[0].hunks).toHaveLength(1);
    expect(r.body[0].hunks[0].lines).toEqual([{ t: '-', s: 'v1' }, { t: '+', s: 'v2' }]);
  });

  it('POST 行级评论：path+line → 201，DB 落库，authorName 为当前用户', async () => {
    const r = await post(`/reviews/${pendingId}/comments`, { path: 'src/a.c', line: 3, body: '这里少判空了' }, cookieRa);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      path: 'src/a.c', line: 3, body: '这里少判空了',
      authorId: raId, authorName: 'it-t14-ra', source: 'human', engine: null,
    });
    expect(typeof r.body.id).toBe('number');

    const row = (await ds.query(
      `SELECT path, line, body, author_id, source, engine FROM review_comments WHERE review_id=$1`, [pendingId],
    ))[0];
    expect(row).toMatchObject({ path: 'src/a.c', line: 3, body: '这里少判空了', author_id: raId, source: 'human', engine: null });
  });

  it('POST 整体评论（path/line 都省略）→ 201，两列均为 NULL', async () => {
    const r = await post(`/reviews/${pendingId}/comments`, { body: '整体看过了' }, cookieRa);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ path: null, line: null, body: '整体看过了', authorName: 'it-t14-ra' });
    const row = (await ds.query(`SELECT path, line FROM review_comments WHERE review_id=$1`, [pendingId]))[0];
    expect(row.path).toBeNull();
    expect(row.line).toBeNull();
  });

  it('只给 path 不给 line → 400 中文错误，且不落库、不改状态', async () => {
    const r = await post(`/reviews/${pendingId}/comments`, { path: 'src/a.c', body: '锚点不全' }, cookieRa);
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('path 与 line 必须同时给出或同时省略');
    expect((await ds.query(`SELECT count(*)::int AS n FROM review_comments WHERE review_id=$1`, [pendingId]))[0].n).toBe(0);
    expect(await statusOf(pendingId)).toMatchObject({ status: 'pending', ai_state: 'pending' });
  });

  it('只给 line 不给 path → 400 中文错误（与上一条对称：CHECK 是双向的）', async () => {
    const r = await post(`/reviews/${pendingId}/comments`, { line: 3, body: '锚点不全' }, cookieRa);
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('path 与 line 必须同时给出或同时省略');
  });

  it('DB CHECK 是底线：直接 INSERT 的违规行被拒（应用层校验之外还有一层）', async () => {
    await expect(ds.query(
      `INSERT INTO review_comments (review_id, path, line, body, author_id, source) VALUES ($1,'src/a.c',NULL,'x',$2,'human')`,
      [pendingId, raId],
    )).rejects.toThrow(/ck_review_comments_anchor/);
    await expect(ds.query(
      `INSERT INTO review_comments (review_id, path, line, body, author_id, source, engine) VALUES ($1,NULL,NULL,'x',NULL,'human',NULL)`,
      [pendingId],
    )).rejects.toThrow(/ck_review_comments_source/);
  });

  it('body 为空 → 400；body 超 4000 字 → 400', async () => {
    const empty = await post(`/reviews/${pendingId}/comments`, { body: '   ' }, cookieRa);
    expect(empty.status).toBe(400);
    expect(empty.body.message).toBe('body 不能为空');

    // 4001 个 ASCII 字符：@MaxLength 数的是 UTF-16 code unit，与 service 的长度口径一致。
    // class-validator 的 message 是**数组**（一条约束一条消息），与 service 抛出的单条中文字符串
    // 形状不同——这里按数组断言，别把两者当成同一种响应。
    const tooLong = await post(`/reviews/${pendingId}/comments`, { body: 'x'.repeat(4001) }, cookieRa);
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.message).toEqual(['body 过长（上限 4000 字符）']);

    // 边界另一侧：正好 4000 字必须**通过**（拒绝 4001 而连 4000 一起拒掉是典型的 off-by-one）
    const boundary = await post(`/reviews/${pendingId}/comments`, { body: 'x'.repeat(4000) }, cookieRa);
    expect(boundary.status).toBe(201);

    expect((await ds.query(`SELECT count(*)::int AS n FROM review_comments WHERE review_id=$1`, [pendingId]))[0].n).toBe(1);
  });

  it('PATCH 编辑自己的人工评论：正文更新、锚点不变；非作者 403；终态 409', async () => {
    const created = await post(`/reviews/${pendingId}/comments`, { path: 'src/a.c', line: 3, body: '原意见' }, cookieRa);
    const id = created.body.id as number;

    const ok = await patch(`/reviews/${pendingId}/comments/${id}`, { body: '改过的意见' }, cookieRa);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id, path: 'src/a.c', line: 3, body: '改过的意见', authorId: raId });

    // 只有作者本人：另一位评审人（含管理员角色）不能改他人意见
    expect((await patch(`/reviews/${pendingId}/comments/${id}`, { body: 'x' }, cookieRb)).status).toBe(403);

    // 评审定稿后冻结：意见是结论记录的一部分，不能再改写
    await ds.query(`UPDATE reviews SET status='approved' WHERE id=$1`, [pendingId]);
    const frozen = await patch(`/reviews/${pendingId}/comments/${id}`, { body: 'x' }, cookieRa);
    expect(frozen.status).toBe(409);
    expect(frozen.body.message).toMatch(/已定稿/);
  });

  it('DELETE 删除自己的人工评论：非作者 403；作者可硬删除，列表不再出现', async () => {
    const created = await post(`/reviews/${pendingId}/comments`, { path: 'src/a.c', line: 3, body: '待删' }, cookieRa);
    const id = created.body.id as number;

    expect((await del(`/reviews/${pendingId}/comments/${id}`, cookieRb)).status).toBe(403);
    const ok = await del(`/reviews/${pendingId}/comments/${id}`, cookieRa);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ deleted: true });

    const list = await get(`/reviews/${pendingId}/comments`, cookieRa);
    expect((list.body as Array<{ id: number }>).some((c) => c.id === id)).toBe(false);
  });

  it('GET comments 按 id 升序，含 AI 与人工混排，AI 的 authorName 为 null、engine 有值', async () => {
    // 先写两条人工评论（顺序即 id 顺序），再从另一条路径插入一条 AI 评论
    const first = await post(`/reviews/${pendingId}/comments`, { body: '第一条' }, cookieRa);
    const second = await post(`/reviews/${pendingId}/comments`, { path: 'src/a.c', line: 1, body: '第二条' }, cookieRb);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    await ds.query(
      `INSERT INTO review_comments (review_id, path, line, body, author_id, source, engine)
       VALUES ($1,NULL,NULL,'AI 看过了',NULL,'ai','llm-rag')`,
      [pendingId],
    );

    const r = await get(`/reviews/${pendingId}/comments`, cookieRa);
    expect(r.status).toBe(200);
    expect(r.body.map((c: { id: number }) => c.id)).toEqual([first.body.id, second.body.id, first.body.id + 2]);
    expect(r.body[0]).toMatchObject({ body: '第一条', authorName: 'it-t14-ra', source: 'human', engine: null });
    expect(r.body[1]).toMatchObject({ body: '第二条', authorName: 'it-t14-rb', path: 'src/a.c', line: 1 });
    expect(r.body[2]).toMatchObject({ body: 'AI 看过了', authorId: null, authorName: null, source: 'ai', engine: 'llm-rag' });

    // 隔离：另一条评审的评论不会串进来
    expect((await get(`/reviews/${otherId}/comments`, cookieRa)).body).toEqual([]);
  });

  it('POST 评论不改变 review.status（设计 §4.2 的状态推进是显式流转的职责）', async () => {
    const r = await post(`/reviews/${pendingId}/comments`, { path: 'src/a.c', line: 3, body: '改一下' }, cookieRa);
    expect(r.status).toBe(201);
    expect(await statusOf(pendingId)).toMatchObject({ status: 'pending', ai_state: 'pending' });
  });

  it('POST body 里的 authorId/source 一律不读：伪造 authorId 仍落在当前登录用户名下', async () => {
    const r = await post(
      `/reviews/${pendingId}/comments`,
      { body: '冒名顶替', authorId: rbId, source: 'ai', engine: 'fake-engine' },
      cookieRa,
    );
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ authorId: raId, authorName: 'it-t14-ra', source: 'human', engine: null });
    const row = (await ds.query(`SELECT author_id, source, engine FROM review_comments WHERE review_id=$1`, [pendingId]))[0];
    expect(row).toMatchObject({ author_id: raId, source: 'human', engine: null });
  });

  it('未登录 → 401（详情/评论/diff 三个读入口一致，且不落库）', async () => {
    expect((await get(`/reviews/${pendingId}`)).status).toBe(401);
    expect((await get(`/reviews/${pendingId}/comments`)).status).toBe(401);
    expect((await get(`/reviews/${pendingId}/diff`)).status).toBe(401);
    const w = await post(`/reviews/${pendingId}/comments`, { body: '匿名' });
    expect(w.status).toBe(401);
    expect((await ds.query(`SELECT count(*)::int AS n FROM review_comments WHERE review_id=$1`, [pendingId]))[0].n).toBe(0);
  });

  it('评审不存在 → 404（详情/评论列表/diff/写评论四个入口一致，不 500）', async () => {
    expect((await get(`/reviews/${MISSING_ID}`, cookieRa)).status).toBe(404);
    expect((await get(`/reviews/${MISSING_ID}/comments`, cookieRa)).status).toBe(404);
    expect((await get(`/reviews/${MISSING_ID}/diff`, cookieRa)).status).toBe(404);
    const w = await post(`/reviews/${MISSING_ID}/comments`, { body: '写给不存在的评审' }, cookieRa);
    expect(w.status).toBe(404);
    expect(w.body.message).toBe('评审不存在');
  });

  it("addAi 写入：author_id 为 NULL、source='ai'、engine='llm-rag'；且 review.status 不变、ai_state 不变", async () => {
    const before = await statusOf(pendingId);
    expect(before).toMatchObject({ status: 'pending', ai_state: 'pending' });

    const created = await comments.addAi(pendingId, 'llm-rag', [
      { path: 'src/a.c', line: 12, severity: 'error', message: '空指针风险', evidence: 'if (p == NULL) 后立即解引用' },
      { path: null, line: null, severity: 'info', message: '整体结构清晰' },
    ]);
    expect(created).toHaveLength(2);
    expect(created[0]).toMatchObject({
      path: 'src/a.c', line: 12, authorId: null, authorName: null, source: 'ai', engine: 'llm-rag',
    });
    expect(created[0].body).toContain('error');
    expect(created[0].body).toContain('空指针风险');
    expect(created[0].body).toContain('if (p == NULL) 后立即解引用');
    expect(created[1]).toMatchObject({ path: null, line: null, authorId: null, source: 'ai', engine: 'llm-rag' });
    expect(created[1].body).not.toContain(undefined as unknown as string);

    const rows = await ds.query(
      `SELECT path, line, body, author_id, source, engine FROM review_comments WHERE review_id=$1 ORDER BY id`, [pendingId],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ path: 'src/a.c', line: 12, author_id: null, source: 'ai', engine: 'llm-rag' });
    expect(rows[1]).toMatchObject({ author_id: null, source: 'ai', engine: 'llm-rag' });

    // AI 无状态变更权：写评论不是流转
    expect(await statusOf(pendingId)).toMatchObject({ status: 'pending', ai_state: 'pending' });
  });

  it('addAi 的入参校验：engine 为空 / findings 为空 → 400，且不落库、不改状态', async () => {
    await expect(comments.addAi(pendingId, '   ', [{ severity: 'info', message: 'x' }])).rejects.toMatchObject({ status: 400 });
    await expect(comments.addAi(pendingId, 'llm-rag', [])).rejects.toMatchObject({ status: 400 });
    await expect(comments.addAi(MISSING_ID, 'llm-rag', [{ severity: 'info', message: 'x' }])).rejects.toMatchObject({ status: 404 });
    expect((await ds.query(`SELECT count(*)::int AS n FROM review_comments WHERE review_id=$1`, [pendingId]))[0].n).toBe(0);
    expect(await statusOf(pendingId)).toMatchObject({ status: 'pending', ai_state: 'pending' });
  });

  it('addHuman 服务面：review 不存在 → 404；path/line 锚点不完整 → 400（DB CHECK 之外的应用层前置校验）', async () => {
    await expect(comments.addHuman(MISSING_ID, raId, { body: 'x' })).rejects.toMatchObject({ status: 404 });
    await expect(comments.addHuman(pendingId, raId, { path: 'src/a.c', body: 'x' })).rejects.toMatchObject({ status: 400 });
    await expect(comments.addHuman(pendingId, raId, { line: 3, body: 'x' })).rejects.toMatchObject({ status: 400 });
    await expect(comments.addHuman(pendingId, raId, { body: '  ' })).rejects.toMatchObject({ status: 400 });
  });

  /**
   * 列表 API（T15 追加的 `GET /reviews`）。
   *
   * 为什么单独立一组：这一条是**前端列表页唯一的数据来源**，它的过滤条件与前端查询串
   * （`buildReviewsQuery`）是一份契约的两端——两边都「看起来对」但拼错参数名时，
   * 页面只表现为「过滤没生效」，没有任何红灯。
   *
   * `mine=true` 的口径由服务端拍板：`assignee_ids @> ARRAY[当前用户]`（T12/T14 的权限口径同源：
   * 登录可读、只看自己是否在指派名单里）。**不接受请求体里传用户 id**——那会变成「查别人的待办」。
   */
  describe('GET /reviews（列表）', () => {
    it('返回分页外壳与列表项（JOIN projects/commits 取项目名与提交人），createdAt 是 ISO 串', async () => {
      const r = await get(`/reviews?projectId=${projectId}&page=1&pageSize=20`, cookieRa);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ page: 1, pageSize: 20 });
      expect(typeof r.body.total).toBe('number');
      const mine = r.body.items.filter((i: { id: number }) => i.id === pendingId);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        id: pendingId, projectId, revision: 2, status: 'pending', assigneeIds: [raId],
        aiState: 'pending', projectName: '评审详情项目', author: 'alice',
      });
      expect(new Date(mine[0].createdAt).toISOString()).toBe(mine[0].createdAt);
      // 按 revision 倒序：新的在前（列表页的默认顺序）
      expect(r.body.items.map((i: { revision: number }) => i.revision))
        .toEqual([...r.body.items.map((i: { revision: number }) => i.revision)].sort((a, b) => b - a));
    });

    it('status 过滤生效：只回该状态的评审', async () => {
      await ds.query(`UPDATE reviews SET status='approved', decided_at=now(), decided_by=$2 WHERE id=$1`, [otherId, raId]);
      const r = await get(`/reviews?projectId=${projectId}&status=approved`, cookieRa);
      expect(r.status).toBe(200);
      expect(r.body.items.map((i: { id: number }) => i.id)).toEqual([otherId]);
      // 反向：pending 里不该再出现它
      const p = await get(`/reviews?projectId=${projectId}&status=pending`, cookieRa);
      expect(p.body.items.map((i: { id: number }) => i.id)).toContain(pendingId);
      expect(p.body.items.map((i: { id: number }) => i.id)).not.toContain(otherId);
    });

    it('mine=true 只回「指派给我」的评审：给别人指派的那些不出现（rb 的视角，同一条数据两种答案）', async () => {
      const forRa = await get(`/reviews?projectId=${projectId}&mine=true`, cookieRa);
      expect(forRa.status).toBe(200);
      expect(forRa.body.items.map((i: { id: number }) => i.id).sort()).toEqual([pendingId, otherId].sort());

      // pendingId / otherId 都只指派了 ra；rb 打开「待我评审」应当是空的
      const forRb = await get(`/reviews?projectId=${projectId}&mine=true`, cookieRb);
      expect(forRb.body.items).toEqual([]);
      // 反向对照：不带 mine 时 rb 也读得到（列表是登录可读，不是仅指派人可读）
      const all = await get(`/reviews?projectId=${projectId}`, cookieRb);
      expect(all.body.items.map((i: { id: number }) => i.id).sort()).toEqual([pendingId, otherId].sort());
    });

    it('分页：pageSize 生效且 total 是过滤后的总数（不是当前页条数）', async () => {
      const r = await get(`/reviews?projectId=${projectId}&page=1&pageSize=1`, cookieRa);
      expect(r.status).toBe(200);
      expect(r.body.items).toHaveLength(1);
      expect(r.body.total).toBeGreaterThanOrEqual(2);
      const p2 = await get(`/reviews?projectId=${projectId}&page=2&pageSize=1`, cookieRa);
      expect(p2.body.page).toBe(2);
      expect(p2.body.items).toHaveLength(1);
      expect(p2.body.items[0].id).not.toBe(r.body.items[0].id);
    });

    it('未登录 → 401（与其他读入口一致）', async () => {
      expect((await get('/reviews')).status).toBe(401);
    });

    it('非法分页参数 → 400（DTO 校验，不落到 SQL 上）', async () => {
      expect((await get('/reviews?page=0', cookieRa)).status).toBe(400);
      expect((await get('/reviews?pageSize=0', cookieRa)).status).toBe(400);
      expect((await get('/reviews?pageSize=99999', cookieRa)).status).toBe(400);
    });
  });
});
