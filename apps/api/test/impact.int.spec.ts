import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import type { CommitImpact } from '@kb/shared';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 已计算（完整 symbol 级）的影响面：与 T6 落库形状一致 */
const fullImpact: CommitImpact = {
  level: 'symbol',
  computed_at: '2026-09-18T10:00:00.000Z',
  files: [
    {
      path: 'libStore/StorePicMgr.c',
      level: 'symbol',
      symbols: [
        { name: 'picStore_DISK', path: 'libStore/StorePicMgr.c', line: 515, kind: 'function', url: '/browse/it/T7/libStore/StorePicMgr.c#L515' },
      ],
      callers: [
        { name: 'storePicTask', path: 'libStore/picTask.c', line: 88, kind: 'function', url: '/browse/it/T7/libStore/picTask.c#L88' },
      ],
    },
  ],
};

/** 只有文件级降级的形态：callers 恒为 []，带 reason 标注 */
const fileLevelImpact: CommitImpact = {
  level: 'file',
  computed_at: '2026-09-18T10:00:01.000Z',
  reason: '文件级降级，未取调用方',
  files: [
    {
      path: 'libStore/other.c',
      level: 'file',
      reason: '文件级降级，未取调用方',
      symbols: [
        { name: 'otherFn', path: 'libStore/other.c', line: 12, kind: 'function', url: '/browse/it/T7/libStore/other.c#L12' },
      ],
      callers: [],
    },
  ],
};

d('impact 查询 API（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let userCookie: string;
  let pid: number;
  let missingPid: number;
  const REV_FULL = 11;
  const REV_FILE = 12;
  const REV_NULL = 13;

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 10).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-t7-admin', $1, 'admin'), ('it-t7-user', $2, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
      [await bcrypt.hash('pw-a', 4), await bcrypt.hash('pw-u', 4)],
    );
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-t7', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-t7-proj', 'x', 'https://127.0.0.1:1/svn/x', 'ready', 'ready' FROM products WHERE slug = 'it-t7'
       ON CONFLICT DO NOTHING`,
    );
    pid = (await ds.query(`SELECT id FROM projects WHERE slug = 'it-t7-proj'`))[0].id;

    // group-project-access：impact 挂在 HistoryController（类级 ProjectAccessGuard）——
    // 「普通 user 角色可读（登录可读）」的收紧前行为以 user 在名单内为前置
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username='it-t7-user' ON CONFLICT DO NOTHING`,
      [pid],
    );

    // 同一项目下三条 revision，覆盖 impact 的三种形态
    for (const [rev, impact] of [
      [REV_FULL, JSON.stringify(fullImpact)],
      [REV_FILE, JSON.stringify(fileLevelImpact)],
      [REV_NULL, null],
    ] as ReadonlyArray<readonly [number, string | null]>) {
      await ds.query(
        `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files, impact)
         VALUES ($1, $2, 'alice', now(), 'm', $3, $4)
         ON CONFLICT (project_id, revision) DO UPDATE SET impact = EXCLUDED.impact`,
        [pid, rev, JSON.stringify(['libStore/StorePicMgr.c']), impact],
      );
    }

    // 项目不存在 → 404 的用例需要「一个不存在的 project id」
    missingPid = 999_999;

    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(
      session({
        name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
        store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
        cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
      }),
    );
    await app.init();
    const login = (u: string, p: string) =>
      request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
    adminCookie = (await login('it-t7-admin', 'pw-a')).headers['set-cookie'][0].split(';')[0];
    userCookie = (await login('it-t7-user', 'pw-u')).headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM commits WHERE project_id = $1`, [pid]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE id = $1`, [pid]).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username IN ('it-t7-admin','it-t7-user')`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('未登录 → 401', async () => {
    const r = await request(app.getHttpServer()).get(`/projects/${pid}/commits/${REV_FULL}/impact`);
    expect(r.status).toBe(401);
  });

  it('普通 user 角色可读（登录可读，不加 @Roles）', async () => {
    const r = await request(app.getHttpServer())
      .get(`/projects/${pid}/commits/${REV_FULL}/impact`)
      .set('Cookie', userCookie);
    expect(r.status).toBe(200);
  });

  it('已计算 → 200 且响应体与 DB 里的 jsonb 逐字段相同', async () => {
    const r = await request(app.getHttpServer())
      .get(`/projects/${pid}/commits/${REV_FULL}/impact`)
      .set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(fullImpact);
    // 直接与落库值比对，证明服务未做任何重排/丢字段/套外壳
    const db = (await ds.query(`SELECT impact FROM commits WHERE project_id = $1 AND revision = $2`, [pid, REV_FULL]))[0].impact;
    expect(r.body).toEqual(db);
  });

  it('文件级降级形态原样返回（callers 为 [] 且带 reason，不被改写为「无调用方」）', async () => {
    const r = await request(app.getHttpServer())
      .get(`/projects/${pid}/commits/${REV_FILE}/impact`)
      .set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(fileLevelImpact);
    expect(r.body.level).toBe('file');
    expect(r.body.files[0].callers).toEqual([]);
    expect(r.body.files[0].reason).toBe('文件级降级，未取调用方');
  });

  it('impact IS NULL → 200 + level:"unavailable" + reason:"尚未计算"（不 404）', async () => {
    const r = await request(app.getHttpServer())
      .get(`/projects/${pid}/commits/${REV_NULL}/impact`)
      .set('Cookie', adminCookie);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ level: 'unavailable', reason: '尚未计算', files: [] });
    // 合成的 computed_at 不得伪装成真实时间戳（空串，不是 new Date() 之类）
    expect(r.body.computed_at).toBe('');
    // 落库仍是 NULL：读接口不得把归一结果写回（本接口是只读的）
    const db = (await ds.query(`SELECT impact FROM commits WHERE project_id = $1 AND revision = $2`, [pid, REV_NULL]))[0].impact;
    expect(db).toBeNull();
  });

  it('commits 行不存在 → 404', async () => {
    const r = await request(app.getHttpServer())
      .get(`/projects/${pid}/commits/99999/impact`)
      .set('Cookie', adminCookie);
    expect(r.status).toBe(404);
  });

  it('项目不存在 → 404', async () => {
    const r = await request(app.getHttpServer())
      .get(`/projects/${missingPid}/commits/${REV_FULL}/impact`)
      .set('Cookie', adminCookie);
    expect(r.status).toBe(404);
  });
});
