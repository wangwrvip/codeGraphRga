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

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 不存在评审的 id：远大于任何 fixture，且是合法整数（不会被 ParseIntPipe 拦成 400） */
const MISSING_ID = 999_999_999;

/**
 * 评审变更文件读取面（GET /reviews/:id/files、GET /reviews/:id/file-diff）。
 *
 * 覆盖三级证据：
 * 1. 列表 = review_files ∪ commits.changed_files（归一、stored=false 并集行、库存序在前）；
 * 2. 单文件按 path 寻址：命中库存直返（不碰 svn）；miss 回退 HistoryService.commitDiff
 *    （svnadmin 临时仓库的真实 `svn diff` 输出）；回退也 miss → 404；
 * 3. 回归护栏：旧端点 GET /reviews/:id/diff 不动、仍 200。
 *
 * review_files 行由用例直接 INSERT（worker 落库面已有单测钉住形状；live 环境还要对
 * 真实评审 7/8 做 E2E 校验），这里测的是 api 读侧对落库形状的消费。
 */
d('评审变更文件 API（集成，svnadmin 临时仓库）', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'kb-reviews-f-'));
  const repoUrl = (): string => `file://${join(tmp, 'repo', 'trunk')}`;
  let app: INestApplication;
  let ds: DataSource;
  let cookie: string;
  let projectId: number;
  let reviewId: number;

  /** 与 worker 落库同形的 hunk（jsonb 字符串由 INSERT 参数 JSON.stringify） */
  const HUNK = JSON.stringify([
    { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [{ t: '-', s: 'v1' }, { t: '+', s: 'v2' }] },
  ]);

  /** 评审 + 提交行。changed_files 故意给**仓库根锚定**形态并夹一条 diff 里没有的路径：
   *  归一（→ a.txt）与并集（only-prop.txt 无文本差异 → stored=false）都要在这组用例里现算。 */
  const seed = async (): Promise<void> => {
    await ds.query(
      `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
       VALUES ($1, 2, 'alice', now(), 'r2 修改', $2)`,
      [projectId, JSON.stringify(['/trunk/a.txt', '/trunk/only-prop.txt'])],
    );
    const rows = await ds.query(
      `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state)
       VALUES ($1, 2, 'pending', '{}', '{}', 'unavailable') RETURNING id`,
      [projectId],
    );
    reviewId = rows[0].id as number;
  };

  beforeAll(async () => {
    // r1 a.txt=v1 → r2 a.txt=v2（骨架同 review-comments.int.spec：文件必须在 r1 就存在）
    mkdirSync(join(tmp, 'seed'), { recursive: true });
    writeFileSync(join(tmp, 'seed', 'a.txt'), 'v1\n');
    execSync(`svnadmin create "${join(tmp, 'repo')}"`);
    execSync(`svn import -q -m "r1 初始导入" "${join(tmp, 'seed')}" "${repoUrl()}/trunk"`);
    execSync(`svn checkout -q "${repoUrl()}/trunk" "${join(tmp, 'co')}"`);
    writeFileSync(join(tmp, 'co', 'a.txt'), 'v2\n');
    execSync(`svn commit -q -m "r2 修改" "${join(tmp, 'co')}"`);
    const log = execSync(`svn log -q "${repoUrl()}"`).toString();
    if (!/^r2 \|/m.test(log)) throw new Error(`夹具异常：r2 未产生（svn log 输出：${log}）`);

    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 12).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const hash = await bcrypt.hash('pw13', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES ('it-rf-ra', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash],
    );
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-rf', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-rf-p', '评审文件项目', $1, 'ready', 'ready' FROM products WHERE slug='it-rf'`, [repoUrl()]);
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-rf-p'`))[0].id;

    // group-project-access：files/file-diff 端点有 assertReviewVisible 项目可见性断言——
    // 操作 user（it-rf-ra）先进名单，内层读取/回退/DTO 语义才回到原 200/404/400
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username='it-rf-ra' ON CONFLICT DO NOTHING`,
      [projectId],
    );

    await seed();

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
      cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();

    const r = await request(app.getHttpServer()).post('/auth/login').send({ username: 'it-rf-ra', password: 'pw13' });
    cookie = r.headers['set-cookie'][0].split(';')[0];
  }, 180_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]).catch(() => undefined);
    await ds?.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE slug='it-rf-p'`).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username='it-rf-ra'`).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    delete process.env.KB_PRODUCTS_ROOT;
    await app?.close();
    await ds?.destroy();
  });

  /** 每条用例自带干净起点：review_files 清空（列表/单文件的库存命中态由各用例自行 INSERT） */
  beforeEach(async () => {
    await ds.query(`DELETE FROM review_files WHERE review_id=$1`, [reviewId]);
  });

  const get = (path: string) => request(app.getHttpServer()).get(path).set('Cookie', cookie);

  it('无库存：列表退化为 commits.changed_files 的归一并集（stored=false），不 500', async () => {
    const r = await get(`/reviews/${reviewId}/files`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ stored: 0, productSlug: 'it-rf', projectSlug: 'it-rf-p' });
    // 仓库根锚定 → 项目相对（/trunk/a.txt → a.txt）；diff 里没有的 only-prop.txt 照样列出
    expect(r.body.files).toEqual([
      { path: 'a.txt', additions: 0, deletions: 0, isBinary: false, isTruncated: false, skipped: false, stored: false },
      { path: 'only-prop.txt', additions: 0, deletions: 0, isBinary: false, isTruncated: false, skipped: false, stored: false },
    ]);
  });

  it('有库存：库存行（落库序）在前、徽标位透传、changed-only 并集行在后', async () => {
    await ds.query(
      `INSERT INTO review_files (review_id, path, additions, deletions, is_binary, is_truncated, skipped, hunks)
       VALUES
         ($1,'a.txt',1,1,false,false,false,$2),
         ($1,'res/logo.png',0,0,true,false,false,'[]'),
         ($1,'big.c',900,900,false,false,true,'[]')`,
      [reviewId, HUNK],
    );
    const r = await get(`/reviews/${reviewId}/files`);
    expect(r.status).toBe(200);
    expect(r.body.stored).toBe(3);
    expect(r.body.files.map((f: { path: string; stored: boolean; isBinary?: boolean; skipped?: boolean }) =>
      [f.path, f.stored, f.isBinary ?? false, f.skipped ?? false],
    )).toEqual([
      ['a.txt', true, false, false],
      ['res/logo.png', true, true, false],
      ['big.c', true, false, true],
      ['only-prop.txt', false, false, false], // 并集行在库存序之后
    ]);
  });

  it('单文件命中库存：200 直返 hunks（不碰 svn——api 容器本来也连不上），状态位透传', async () => {
    await ds.query(
      `INSERT INTO review_files (review_id, path, additions, deletions, is_binary, is_truncated, skipped, hunks)
       VALUES ($1,'a.txt',1,1,false,true,false,$2)`,
      [reviewId, HUNK],
    );
    const r = await get(`/reviews/${reviewId}/file-diff?path=${encodeURIComponent('a.txt')}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1, isBinary: false, isTruncated: true, skipped: false });
    expect(r.body.hunks[0].lines).toEqual([{ t: '-', s: 'v1' }, { t: '+', s: 'v2' }]);
  });

  it('单文件 miss：回退实时拉取（svnadmin 临时仓库的真实 diff），path 归一后可命中', async () => {
    const r = await get(`/reviews/${reviewId}/file-diff?path=${encodeURIComponent('a.txt')}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1, isBinary: false, isTruncated: false, skipped: false });
    expect(r.body.hunks[0].lines).toEqual([{ t: '-', s: 'v1' }, { t: '+', s: 'v2' }]);
  });

  it('回退也 miss（纯属性变更，diff 无 Index 段）→ 404；不存在的评审 → 404；缺 path → 400', async () => {
    expect((await get(`/reviews/${reviewId}/file-diff?path=${encodeURIComponent('only-prop.txt')}`)).status).toBe(404);
    expect((await get(`/reviews/${MISSING_ID}/files`)).status).toBe(404);
    expect((await get(`/reviews/${MISSING_ID}/file-diff`)).status).toBe(400);
    expect((await get(`/reviews/${reviewId}/file-diff`)).status).toBe(400);
  });

  it('回归护栏：旧端点 GET /reviews/:id/diff 仍 200（web 迁走前的兼容面不动）', async () => {
    const r = await get(`/reviews/${reviewId}/diff`);
    expect(r.status).toBe(200);
    expect(r.body[0]).toMatchObject({ path: 'a.txt', additions: 1, deletions: 1 });
  });
});
