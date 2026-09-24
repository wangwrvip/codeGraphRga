import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Queue } from 'bullmq';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import {
  QUEUE_NOTIFY,
  QUEUE_REVIEW_TIMEOUT,
  SESSION_TTL_MS,
  loadPlatformConfig,
  reviewTimeoutJobId,
  type NotifyJobData,
} from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';
import { ReviewQueues } from '../src/reviews/reviews.module';
import { NOOP_TIMEOUT_REMOVER, REVIEW_TIMEOUT_REMOVER } from '../src/reviews/types';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * 本用例的队列落 **db12**，不落默认 db0。
 *
 * 理由（与 T20 的 `full-loop.int.spec.ts` 同款纪律，见那里的 ④ 段）：db0 上住着本机
 * dev 栈（`pnpm dev:worker` → `apps/worker/dist/main`）的常驻消费者，它会在**毫秒级**
 * 把这里的 job 抢走，并按生产者设的 `removeOnComplete: true` 抹掉 ⇒ 下面
 * 「队列里有且只有一条 direct job」这类断言**必然拿到空数组**（实测事件流：
 * `added → active → completed` 间隔 7ms）。这是**环境耦合**，不是断言太严——
 * 断言一字未改，只是把队列挪到常驻 worker 够不着的 db。
 *
 * 取 db12 而不是 db13：db13 已被 `apps/worker/test/full-loop.int.spec.ts` 占用，
 * 它对**同名队列**（`commit-notify` / `review-timeout`）做整队列 drain；两个文件
 * 各占一个非默认 db，才能在「万一并行执行」时也互不删对方的 job。
 * 队列名与 db 一一对应是本仓既有约定（db13 full-loop / db14 impact / db15 notify 等）。
 */
const QUEUE_DB = 12;

/**
 * 评审路由规则（管理端 CRUD）+ 结果回流（终态副作用）。
 *
 * 三条硬要求（本文件即它们的证据）：
 * 1. **`GET /admin/users` 只回 `{id, username, role}`**：这是安全面（password_hash 不得出网）；
 * 2. **结果回流不经过 api 的渠道能力**：api 只投 `direct` notify job，站内信与渠道都在 worker 收口；
 *    作者映射不到时退化成「只给 admin 写站内信 + 审计」，不静默丢事件；
 * 3. **终态后两个 review-timeout job 真的从队列里消失**：T12 只留了注入点（默认 no-op），
 *    若 T13 忘记替换 provider，**不会有任何测试变红**——所以这里断到「队列里那两个 job 没了」，
 *    而不是「remover 被调用了」。
 */
d('评审路由规则与结果回流（集成：真实 PG + Redis）', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'kb-review-routes-'));
  let app: INestApplication;
  let ds: DataSource;
  let cfg = loadPlatformConfig(process.cwd());
  let projectId: number;
  let ra: number;       // 指派人（role=user）
  let plain: number;    // 非 admin 普通用户
  let admin: number;    // admin
  let author: number;   // 提交人（与 commits.author 精确匹配）
  let cookieRa: string;
  let cookiePlain: string;
  let cookieAdmin: string;
  let mappedId: number;    // revision 501 的评审（author 可映射）
  let unmappedId: number;  // revision 502 的评审（author 不在平台）
  let timeoutQueue: Queue;
  let notifyQueue: Queue;

  const reviewsOf = (reviewId: number) => `SELECT * FROM reviews WHERE id=$1`;

  const inboxOf = async (userId: number) =>
    (await ds.query(
      `SELECT user_id, title, body, link, level FROM notifications WHERE user_id=$1 ORDER BY id`,
      [userId],
    )) as Array<{ user_id: number; title: string; body: string; link: string | null; level: string }>;

  /** 从队列里取本项目的 direct notify job（api 侧不设 jobId，故按载荷认领） */
  const directJobs = async (): Promise<Array<{ id?: string; data: NotifyJobData }>> => {
    const jobs = await notifyQueue.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed', 'paused']);
    return jobs.filter((j) => (j.data as NotifyJobData)?.projectId === projectId && !!(j.data as NotifyJobData)?.direct) as never;
  };

  const cleanQueues = async (): Promise<void> => {
    for (const q of [notifyQueue, timeoutQueue]) {
      for (const j of await q.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed', 'paused'])) {
        if ((j.data as { projectId?: number })?.projectId === projectId) await j.remove().catch(() => undefined);
      }
    }
  };

  /**
   * 收尾用：清空 db12 上这两条队列的**全部** job。
   *
   * `cleanQueues` 按 projectId 认领（本用例自己投的 job 才删），但 review-timeout 的载荷是
   * `{reviewId, escalate}`——**没有 projectId**，那两条 delayed job 谁也认领不了。挪到 db12
   * 之前无所谓（db0 上的常驻 worker 会把它们消费掉），现在没人消费了，不显式清就会在测试库里
   * 越积越多。db12 是本文件独占的（见 QUEUE_DB），所以这里可以整队列清。
   */
  const drainQueues = async (): Promise<void> => {
    for (const q of [notifyQueue, timeoutQueue]) {
      if (!q) continue;
      for (const j of await q.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed', 'paused'])) {
        await j.remove().catch(() => undefined);
      }
    }
  };

  const put = (body: unknown, cookie?: string) => {
    const r = request(app.getHttpServer()).put(`/admin/projects/${projectId}/review-routes`).send(body as object);
    return cookie ? r.set('Cookie', cookie) : r;
  };

  const get = (path: string, cookie?: string) => {
    const r = request(app.getHttpServer()).get(path);
    return cookie ? r.set('Cookie', cookie) : r;
  };

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp; // 保险：本任务不碰 svn，也绝不写真实 products/
    process.env.KB_MASTER_KEY = Buffer.alloc(32, 13).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const hash = await bcrypt.hash('pw12', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-t13x-ra', $1, 'user'), ('it-t13x-plain', $1, 'user'),
        ('it-t13x-admin', $1, 'admin'), ('it-t13x-author', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
      [hash],
    );
    const idOf = async (u: string): Promise<number> => (await ds.query(`SELECT id FROM users WHERE username=$1`, [u]))[0].id;
    ra = await idOf('it-t13x-ra');
    plain = await idOf('it-t13x-plain');
    admin = await idOf('it-t13x-admin');
    author = await idOf('it-t13x-author');

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-t13x-p','路由集成产品') ON CONFLICT (slug) DO NOTHING`);
    await ds.query(`DELETE FROM projects WHERE slug = 'it-t13x-main'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-t13x-main', '路由主项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-t13x-p'`,
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-t13x-main'`))[0].id;

    // group-project-access：结果回流/终态取消用例以 it-t13x-ra（user 角色）走 transition，
    // 须先在项目名单内，内层指派人/回流语义才回到原 200（admin 路由不受名单限制）
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username='it-t13x-ra' ON CONFLICT DO NOTHING`,
      [projectId],
    );

    // 两条评审：501 的提交人可映射，502 的提交人不在平台
    await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]);
    await ds.query(
      `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state)
       VALUES ($1, 501, 'pending', $2, $2, 'unavailable'), ($1, 502, 'reviewing', $2, $2, 'unavailable')`,
      [projectId, [ra]],
    );
    mappedId = (await ds.query(`SELECT id FROM reviews WHERE project_id=$1 AND revision=501`, [projectId]))[0].id;
    unmappedId = (await ds.query(`SELECT id FROM reviews WHERE project_id=$1 AND revision=502`, [projectId]))[0].id;
    await ds.query(
      `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
       VALUES ($1, 501, 'it-t13x-author', now(), '可映射提交人', '["driver/a.c"]'),
              ($1, 502, 'ghost-user',     now(), '平台外的提交人', '["driver/b.c"]')
       ON CONFLICT (project_id, revision) DO UPDATE SET author = EXCLUDED.author`,
      [projectId],
    );

    // —— 队列必须先于 app 建好，并覆盖进 ReviewsModule ——
    //
    // ReviewsModule 的那两条生产者队列（结果回流 → `QUEUE_NOTIFY`、终态取消 →
    // `QUEUE_REVIEW_TIMEOUT`）是模块内部按 `cfg.redis`（无 db 段 ⇒ db0）自建的。不覆盖的话
    // api 会把 job 投进 db0（被常驻 worker 抢走），而本用例在 db12 上读 —— 见 QUEUE_DB。
    // 覆盖成同一批 Queue 实例后，生产者的落点与断言的读点才是同一个 db
    // （装配手法与 T20 `full-loop.int.spec.ts` 覆写 ReviewQueues 完全一致）。
    const conn = { host: cfg.redis.host, port: cfg.redis.port, db: QUEUE_DB };
    timeoutQueue = new Queue(QUEUE_REVIEW_TIMEOUT, { connection: conn });
    notifyQueue = new Queue(QUEUE_NOTIFY, { connection: conn });
    await Promise.all([timeoutQueue.waitUntilReady(), notifyQueue.waitUntilReady()]);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ReviewQueues)
      .useValue({ timeout: timeoutQueue, notify: notifyQueue, onModuleDestroy: async () => undefined })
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
    cookieRa = await login('it-t13x-ra');
    cookiePlain = await login('it-t13x-plain');
    cookieAdmin = await login('it-t13x-admin');
  }, 180_000);

  afterAll(async () => {
    await drainQueues().catch(() => undefined);
    await timeoutQueue?.close().catch(() => undefined);
    await notifyQueue?.close().catch(() => undefined);
    if (ds) {
      await ds.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug='it-t13x-main'`).catch(() => undefined);
      await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[ra, plain, admin, author]]).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username LIKE 'it-t13x-%'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
  });

  beforeEach(async () => {
    await cleanQueues();
    await ds.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[ra, plain, admin, author]]);
    // 多票共识（task 1.2 语义）：复位 reviews 行**不会**清表态行，残留的 UNIQUE(review_id,user_id)
    // 会让下一用例的 repeat 表态撞 23505→409——先清再复位
    await ds.query(`DELETE FROM review_verdicts WHERE review_id = ANY($1)`, [[mappedId, unmappedId]]);
    // 复位两条评审到初始态与初始指派人
    await ds.query(
      `UPDATE reviews SET status='pending', assignee_ids=$2, decided_at=NULL, decided_by=NULL WHERE id=$1`,
      [mappedId, [ra]],
    );
    await ds.query(
      `UPDATE reviews SET status='reviewing', assignee_ids=$2, decided_at=NULL, decided_by=NULL WHERE id=$1`,
      [unmappedId, [ra]],
    );
    // 路由保存现在会带出评审人自动订阅副作用（task 2.2），用例间要隔离
    await ds.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId]);
  });

  // —— ① 路由规则管理端 CRUD ——

  describe('PUT/GET /admin/projects/:id/review-routes', () => {
    it('PUT 整体替换：先写 2 条再写 1 条 → DB 只剩 1 条', async () => {
      const two = await put(
        { routes: [{ pattern: 'driver/**', reviewerIds: [ra], priority: 10 }, { pattern: 'app/**', reviewerIds: [plain], priority: 20 }] },
        cookieAdmin,
      );
      expect(two.status).toBe(200);
      expect(await ds.query(`SELECT id FROM review_routes WHERE project_id=$1`, [projectId])).toHaveLength(2);

      const one = await put({ routes: [{ pattern: 'docs/**', reviewerIds: [plain], priority: 5 }] }, cookieAdmin);
      expect(one.status).toBe(200);
      const rows = (await ds.query(
        `SELECT pattern, reviewer_ids, priority FROM review_routes WHERE project_id=$1`,
        [projectId],
      )) as Array<{ pattern: string; reviewer_ids: number[]; priority: number }>;
      expect(rows).toHaveLength(1); // 整体替换：旧的 driver/app 两条必须消失
      expect(rows[0]).toMatchObject({ pattern: 'docs/**', reviewer_ids: [plain], priority: 5 });
    });

    it('GET 按 priority, id 升序回读（路由引擎「平局按 id 升序」的入参顺序契约）', async () => {
      // 请求里的顺序就是同优先级规则的落库顺序（id 递增）⇒ 回读顺序 = 平局时的决胜顺序。
      // 即：同优先级下「管理端排在前面」的那条先命中，前端排序即语义，不是装饰。
      await put(
        {
          routes: [
            { pattern: 'c/**', reviewerIds: [plain], priority: 20 },
            { pattern: 'a/**', reviewerIds: [ra], priority: 20 },
            { pattern: 'b/**', reviewerIds: [ra], priority: 10 },
          ],
        },
        cookieAdmin,
      );

      const r = await get(`/admin/projects/${projectId}/review-routes`, cookieAdmin);

      expect(r.status).toBe(200);
      expect(r.body).toEqual([
        { pattern: 'b/**', reviewerIds: [ra], priority: 10 },   // 优先级高者在前
        { pattern: 'c/**', reviewerIds: [plain], priority: 20 }, // 平局：先写入者在前
        { pattern: 'a/**', reviewerIds: [ra], priority: 20 },
      ]);
    });

    it("pattern 非法（含 '['）→ 400，且不写库", async () => {
      const r = await put({ routes: [{ pattern: 'driver/[abc]/**', reviewerIds: [ra], priority: 10 }] }, cookieAdmin);

      expect(r.status).toBe(400);
      expect(String(r.body.message)).toContain('pattern');
      expect(await ds.query(`SELECT id FROM review_routes WHERE project_id=$1`, [projectId])).toHaveLength(0);
    });

    it('N-4/M-1：与订阅共用同一个校验器 —— 深回溯与永哑 pattern 在这里同样 400', async () => {
      // 本端点**不 trim**（不像 /subscriptions 会 trim 后再校验）⇒ 首尾空格的 pattern 会原样落库、
      // 此后永远不命中（哑），这里正是它唯一的写入面。
      for (const bad of ['**/'.repeat(10) + 'x.c', 'driver/** ', ' ./x']) {
        const r = await put({ routes: [{ pattern: bad, reviewerIds: [ra], priority: 10 }] }, cookieAdmin);
        expect(r.status, `pattern=${JSON.stringify(bad)} 应被拒`).toBe(400);
      }
      expect(await ds.query(`SELECT id FROM review_routes WHERE project_id=$1`, [projectId])).toHaveLength(0);
    });

    it('reviewerIds 含不存在的用户 id → 400（中文错误），且不写库', async () => {
      const r = await put({ routes: [{ pattern: 'driver/**', reviewerIds: [999_999_999], priority: 10 }] }, cookieAdmin);

      expect(r.status).toBe(400);
      expect(String(r.body.message)).toContain('评审人');
      expect(await ds.query(`SELECT id FROM review_routes WHERE project_id=$1`, [projectId])).toHaveLength(0);
    });

    it('名单外普通用户 → 404 同形「项目不存在」（PUT 与 GET 都拦）', async () => {
      // it-t13x-plain 不在 project_user_access 名单内：方法级 @Roles('admin','user') 放行角色，
      // ProjectAccessGuard 执行真正授权——未授权与不存在同形 404（防枚举，读写一致）
      const deniedPut = await put({ routes: [] }, cookiePlain);
      expect(deniedPut.status).toBe(404);
      expect(deniedPut.body.message).toBe('项目不存在');
      const deniedGet = await get(`/admin/projects/${projectId}/review-routes`, cookiePlain);
      expect(deniedGet.status).toBe(404);
      expect(deniedGet.body).toStrictEqual(deniedPut.body);   // 同形：读写一致
      // 未登录仍由全局 SessionsGuard 兜 401（开放面只对「名单内项目管理员」，不对匿名）
      expect((await get(`/admin/projects/${projectId}/review-routes`)).status).toBe(401);
    });

    it('项目管理员（名单内 ra）GET/PUT 与 admin 一致', async () => {
      const got = await get(`/admin/projects/${projectId}/review-routes`, cookieRa);
      expect(got.status).toBe(200);

      const putByRa = await put({ routes: [{ pattern: 'pm/**', reviewerIds: [ra], priority: 1 }] }, cookieRa);
      expect(putByRa.status).toBe(200);
      expect(putByRa.body).toEqual([{ pattern: 'pm/**', reviewerIds: [ra], priority: 1 }]);
    });

    it('PUT 写审计行：kind=review-routes，白名单 detail，无敏感字样', async () => {
      await put({ routes: [{ pattern: 'aud/**', reviewerIds: [ra], priority: 3 }] }, cookieAdmin);
      const rows = (await ds.query(
        `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 AND kind='review-routes'`,
        [projectId],
      )) as Array<{ kind: string; status: string; detail: Record<string, unknown> }>;
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('ok');
      expect(rows[0].detail).toMatchObject({
        action: 'replace',
        actor: { id: admin, username: 'it-t13x-admin', role: 'admin' },
        added: [{ pattern: 'aud/**', reviewerIds: [ra], priority: 3 }],
      });
      expect(JSON.stringify(rows[0].detail)).not.toMatch(/password|token|cred/i);
    });
  });

  // —— ② 管理端用户检索（安全面） ——

  describe('GET /admin/users', () => {
    it('q 命中 → 返回匹配用户，字段为 id/username/role/email/disabled（无 password_hash）', async () => {
      const r = await get('/admin/users?q=it-t13x-a', cookieAdmin);

      expect(r.status).toBe(200);
      const names = (r.body as Array<{ username: string }>).map((u) => u.username).sort();
      expect(names).toContain('it-t13x-admin');
      expect(names).toContain('it-t13x-author');
      expect(names).not.toContain('it-t13x-plain');
      // 安全面：响应字段白名单（admin-user-management 扩展 email/disabled 后的完整清单）
      for (const u of r.body as Array<Record<string, unknown>>) {
        expect(Object.keys(u).sort()).toEqual(['disabled', 'email', 'id', 'role', 'username']);
      }
      expect(JSON.stringify(r.body)).not.toContain('password_hash');
      expect(JSON.stringify(r.body)).not.toContain('$2'); // bcrypt hash 的前缀
    });

    it('非 admin → 403；未登录 → 401', async () => {
      expect((await get('/admin/users?q=it-t13x', cookiePlain)).status).toBe(403);
      expect((await get('/admin/users?q=it-t13x')).status).toBe(401);
    });
  });

  // —— ③ 结果回流（终态副作用）：api 只投 direct job，不碰渠道 ——

  describe('评审结果回流', () => {
    it('author 可映射 → 投出含 direct.userIds=[提交人] 的 notify job，api 自己不写站内信', async () => {
      const r = await request(app.getHttpServer())
        .post(`/reviews/${mappedId}/transition`)
        .set('Cookie', cookieRa)
        .send({ to: 'approved' });

      expect(r.status).toBe(200);
      const jobs = await directJobs();
      expect(jobs).toHaveLength(1);
      expect(jobs[0].data).toMatchObject({ projectId, batchId: `review-done:${mappedId}` });
      expect(jobs[0].data.direct).toMatchObject({ userIds: [author], link: `/reviews/${mappedId}`, level: 'info' });
      expect(jobs[0].data.direct!.title).toContain('通过');
      // 站内信与渠道都在 worker 收口（design §3.2：解密只在 worker）⇒ api 侧一行站内信都不写
      expect(await inboxOf(author)).toHaveLength(0);
      expect(await inboxOf(admin)).toHaveLength(0);
    });

    it("author 映射不到 → 只给 admin 写站内信 + 审计 review/info{reason:'author-unmapped'}", async () => {
      const r = await request(app.getHttpServer())
        .post(`/reviews/${unmappedId}/transition`)
        .set('Cookie', cookieRa)
        .send({ to: 'rejected' });

      expect(r.status).toBe(200);
      const inbox = await inboxOf(admin);
      expect(inbox).toHaveLength(1);
      expect(inbox[0].link).toBe(`/reviews/${unmappedId}`);
      expect(inbox[0].body).toContain('ghost-user');
      // 审计落在 review 域，带原因与作者名（否则「通知没发出去」事后无从追起）
      const audits = (await ds.query(
        `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 AND kind='review'`,
        [projectId],
      )) as Array<{ kind: string; status: string; detail: Record<string, unknown> }>;
      expect(audits).toHaveLength(1);
      expect(audits[0].status).toBe('info');
      expect(audits[0].detail).toMatchObject({ reason: 'author-unmapped', author: 'ghost-user' });
      // 映射不到就不投 direct job（空收件人的定向通知只会白跑一趟）
      expect(await directJobs()).toHaveLength(0);
    });

    it('中间态（pending → reviewing）不触发结果回流：没有 notify job、没有站内信、没有审计', async () => {
      // 加宽被指派：ra 一票只占半数 ⇒ 首票把 pending 升 reviewing，不聚合出终态（多票共识）
      await ds.query(`UPDATE reviews SET assignee_ids=$2 WHERE id=$1`, [mappedId, [ra, plain]]);
      const r = await request(app.getHttpServer())
        .post(`/reviews/${mappedId}/transition`)
        .set('Cookie', cookieRa)
        .send({ to: 'approved' });

      expect(r.status).toBe(200);
      expect(r.body.status).toBe('reviewing');
      expect(await directJobs()).toHaveLength(0);
      expect(await inboxOf(author)).toHaveLength(0);
      expect(await inboxOf(admin)).toHaveLength(0);
      expect(await ds.query(`SELECT id FROM sync_events WHERE project_id=$1 AND kind='review'`, [projectId])).toHaveLength(0);
    });
  });

  // —— ④ 终态后两个 delayed job 真的被移除（T12 注入点的接线验收） ——

  describe('终态取消 review-timeout 延迟任务', () => {
    it('到达终态后队列里那两个 job 真的没了（而不是只调用了 remover）', async () => {
      // 接线前提断言：provider 必须是真实现，不能还是 T12 的 no-op
      expect(app.get(REVIEW_TIMEOUT_REMOVER)).not.toBe(NOOP_TIMEOUT_REMOVER);

      const remindId = reviewTimeoutJobId(mappedId, 'remind');
      const escalateId = reviewTimeoutJobId(mappedId, 'escalate');
      await timeoutQueue.add('timeout', { reviewId: mappedId, escalate: false }, { jobId: remindId, delay: 3600e3 });
      await timeoutQueue.add('timeout', { reviewId: mappedId, escalate: true }, { jobId: escalateId, delay: 7200e3 });
      // 先证明两个 job 真的在队列里（否则下面的「没了」是空断言）
      expect(await timeoutQueue.getJob(remindId)).toBeDefined();
      expect(await timeoutQueue.getJob(escalateId)).toBeDefined();

      const r = await request(app.getHttpServer())
        .post(`/reviews/${mappedId}/transition`)
        .set('Cookie', cookieRa)
        .send({ to: 'approved' });

      expect(r.status).toBe(200);
      expect(await timeoutQueue.getJob(remindId)).toBeUndefined();
      expect(await timeoutQueue.getJob(escalateId)).toBeUndefined();
    });

    it('非终态（pending → reviewing）不动队列里的两个 job（还在评审中，提醒必须留着）', async () => {
      const remindId = reviewTimeoutJobId(mappedId, 'remind');
      const escalateId = reviewTimeoutJobId(mappedId, 'escalate');
      await timeoutQueue.add('timeout', { reviewId: mappedId, escalate: false }, { jobId: remindId, delay: 3600e3 });
      await timeoutQueue.add('timeout', { reviewId: mappedId, escalate: true }, { jobId: escalateId, delay: 7200e3 });

      // 加宽被指派：ra 一票只升 reviewing（非终态），remover 不得碰队列
      await ds.query(`UPDATE reviews SET assignee_ids=$2 WHERE id=$1`, [mappedId, [ra, plain]]);
      const r = await request(app.getHttpServer())
        .post(`/reviews/${mappedId}/transition`)
        .set('Cookie', cookieRa)
        .send({ to: 'approved' });

      expect(r.status).toBe(200);
      expect(r.body.status).toBe('reviewing');
      expect(await timeoutQueue.getJob(remindId)).toBeDefined();
      expect(await timeoutQueue.getJob(escalateId)).toBeDefined();
    });
  });
});
