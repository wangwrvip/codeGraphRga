import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { SESSION_TTL_MS, loadPlatformConfig } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';
import { ReviewQueues } from '../src/reviews/reviews.module';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * 通知中心 API（集成）：真实 PG(kb_test) + 真实 Nest 应用（全局 SessionsGuard/RolesGuard 生效）。
 *
 * 安全面是本用例的重点（与 T10 的 subscriptions.int.spec 同口径）：
 * - 用户 id 一律取自 session，请求体/查询串里的 userId 不生效；
 * - 「他人的通知」→ 404（不泄露存在性），且**越权已读不得静默成功**；
 * - markAllRead 的 updated 只数本人未读，不影响他人。
 *
 * 分页/POST 写操作都走真实 SQL，故这里同时钉住两条平台纪律：
 * 裸 `query()` 对 UPDATE 返回 `[rows, rowCount]` 二元组（`rows.length` 恒为 2），
 * 写行数必须读 repository 的 `affected` 或解构出的 rowCount——用 `.length` 判会恒真。
 */
d('通知中心 API（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let u1Cookie: string;
  let u2Cookie: string;
  let u1Id: number;
  let u2Id: number;
  /** 重发用例：两个 admin + 一个真实项目（重发要求 project_id 非空） */
  let a1Cookie: string;
  let a2Cookie: string;
  let a1Id: number;
  let a2Id: number;
  let projectId: number;
  const EXTRA_USERS = ['it-nc-a1', 'it-nc-a2'];

  const get = (p: string, c?: string) => {
    const r = request(app.getHttpServer()).get(p);
    return c ? r.set('Cookie', c) : r;
  };
  const post = (p: string, c: string) => request(app.getHttpServer()).post(p).set('Cookie', c);

  /** 直接插站内信（写入面已由 T8 的 shared 实现与用例覆盖，这里只需要夹具行），返回 id */
  const seedInbox = async (userId: number, n: number, opts?: { level?: string }): Promise<number[]> => {
    const ids: number[] = [];
    for (let i = 0; i < n; i++) {
      const rows = (await ds.query(
        `INSERT INTO notifications (user_id, project_id, title, body, link, level)
         VALUES ($1, NULL, $2, $3, $4, $5) RETURNING id`,
        [userId, `标题-${i}`, `正文-${i}`, `/reviews/${i}`, opts?.level ?? 'info'],
      )) as Array<{ id: number }>;
      ids.push(rows[0].id);
    }
    return ids;
  };

  /** 插一条带可选重发载荷的通知（重发用例的夹具），返回 id */
  const seedNote = async (
    userId: number,
    title: string,
    body: string,
    resendPayload?: unknown,
  ): Promise<number> => {
    const rows = (await ds.query(
      `INSERT INTO notifications (user_id, project_id, title, body, link, level, resend_payload)
       VALUES ($1, $2, $3, $4, NULL, 'info', $5::jsonb) RETURNING id`,
      [userId, projectId, title, body, resendPayload === undefined ? null : JSON.stringify(resendPayload)],
    )) as Array<{ id: number }>;
    return rows[0].id;
  };

  /** 某用户某条通知的 read_at（undefined 表示行不存在） */
  const readAt = async (id: number): Promise<Date | null | undefined> => {
    const rows = (await ds.query(`SELECT read_at FROM notifications WHERE id=$1`, [id])) as Array<{ read_at: Date | null }>;
    return rows[0] ? rows[0].read_at : undefined;
  };

  const unreadOf = async (userId: number): Promise<number> => {
    const rows = (await ds.query(`SELECT count(*)::int AS c FROM notifications WHERE user_id=$1 AND read_at IS NULL`, [userId])) as Array<{ c: number }>;
    return rows[0].c;
  };

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-nc-u1', $1, 'user'), ('it-nc-u2', $2, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'user'`,
      [await bcrypt.hash('pw-1', 4), await bcrypt.hash('pw-2', 4)],
    );
    u1Id = ((await ds.query(`SELECT id FROM users WHERE username='it-nc-u1'`)) as Array<{ id: number }>)[0].id;
    u2Id = ((await ds.query(`SELECT id FROM users WHERE username='it-nc-u2'`)) as Array<{ id: number }>)[0].id;

    // 重发用例：两个 admin（a1 = 通知所有者，a2 = 试图重发他人通知的第二个 admin）
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES ('it-nc-a1', $1, 'admin'), ('it-nc-a2', $2, 'admin')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'admin'`,
      [await bcrypt.hash('pw-a1', 4), await bcrypt.hash('pw-a2', 4)],
    );
    a1Id = ((await ds.query(`SELECT id FROM users WHERE username='it-nc-a1'`)) as Array<{ id: number }>)[0].id;
    a2Id = ((await ds.query(`SELECT id FROM users WHERE username='it-nc-a2'`)) as Array<{ id: number }>)[0].id;

    // 通知行的 project_id 有外键；重发服务拒绝 NULL 项目，故造一个最小项目
    await ds.query(
      `INSERT INTO products (slug, name) VALUES ('it-nc-prod', 'IT 通知产品')
       ON CONFLICT (slug) DO NOTHING`,
    );
    const prodId = ((await ds.query(`SELECT id FROM products WHERE slug='it-nc-prod'`)) as Array<{ id: number }>)[0].id;
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, has_cert, status, index_status)
       VALUES ($1, 'it-nc-proj', 'IT 通知项目', 'http://svn.example/it-nc', false, 'idle', 'idle')
       ON CONFLICT (product_id, slug) DO NOTHING`,
      [prodId],
    );
    projectId = ((await ds.query(`SELECT id FROM projects WHERE slug='it-nc-proj'`)) as Array<{ id: number }>)[0].id;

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

    const login = async (u: string, p: string) =>
      (await request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p })).headers['set-cookie'][0].split(';')[0];
    u1Cookie = await login('it-nc-u1', 'pw-1');
    u2Cookie = await login('it-nc-u2', 'pw-2');
    a1Cookie = await login('it-nc-a1', 'pw-a1');
    a2Cookie = await login('it-nc-a2', 'pw-a2');
  }, 120_000);

  afterAll(async () => {
    if (ds) {
      // 站内信随用户删除一并清理（notifications.user_id 外键 ON DELETE CASCADE 由迁移定义；
      // 这里仍显式删一遍，避免 CASCADE 缺失时残留夹具污染后续用例的分页计数）
      await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[u1Id, u2Id, a1Id, a2Id]]).catch(() => undefined);
      await ds.query(`DELETE FROM notifications WHERE project_id = $1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username = ANY($1)`, [['it-nc-u1', 'it-nc-u2', ...EXTRA_USERS]]).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug = 'it-nc-proj'`).catch(() => undefined);
      await ds.query(`DELETE FROM products WHERE slug = 'it-nc-prod'`).catch(() => undefined);
    }
    await app?.close();
    await ds?.destroy();
  });

  it('用例 7：未登录 → 401；普通 user 只看到自己的通知（各插 3 条 → 各自只读到 3 条）', async () => {
    expect((await get('/notifications')).status).toBe(401);
    expect((await post('/notifications/read-all', '').unset('Cookie')).status).toBe(401);

    await seedInbox(u1Id, 3);
    await seedInbox(u2Id, 3);

    const r1 = await get('/notifications', u1Cookie);
    expect(r1.status).toBe(200);
    expect(r1.body.total).toBe(3);
    expect(r1.body.items).toHaveLength(3);
    expect(r1.body.unread).toBe(3);

    const r2 = await get('/notifications', u2Cookie);
    expect(r2.body.total).toBe(3);
    expect(r2.body.unread).toBe(3);

    // 越权面：查询串里的 userId 不生效（接口上不存在「以他人身份读」的表达能力）
    const spoof = await get(`/notifications?userId=${u2Id}`, u1Cookie);
    expect(spoof.body.total).toBe(3);
    expect(spoof.body.items.every((n: { id: number }) => n.id !== undefined)).toBe(true);
    // u1 的列表里不出现 u2 的行
    const u2Ids = new Set(((await ds.query(`SELECT id FROM notifications WHERE user_id=$1`, [u2Id])) as Array<{ id: number }>).map((x) => x.id));
    expect((r1.body.items as Array<{ id: number }>).some((n) => u2Ids.has(n.id))).toBe(false);
  });

  it('用例 1：GET 分页——插 25 条 → 第 1 页 20 条、total=25、unread=25', async () => {
    await seedInbox(u1Id, 25);

    const r = await get('/notifications', u1Cookie);
    expect(r.status).toBe(200);
    expect(r.body.page).toBe(1);
    expect(r.body.pageSize).toBe(20);
    expect(r.body.items).toHaveLength(20);
    expect(r.body.total).toBe(28);   // 3（上一用例）+ 25
    expect(r.body.unread).toBe(28);

    // 分页对象形状：不多不少这几个字段（body/link/level/readAt/createdAt/projectId/canResend 缺一不可）
    expect(Object.keys(r.body as object).sort()).toEqual(['items', 'page', 'pageSize', 'total', 'unread']);
    expect(Object.keys(r.body.items[0] as object).sort()).toEqual(
      ['body', 'canResend', 'createdAt', 'id', 'level', 'link', 'projectId', 'readAt', 'title'],
    );

    // 第 2 页是剩余的 8 条，且两页不重叠
    const p2 = await get('/notifications?page=2', u1Cookie);
    expect(p2.body.items).toHaveLength(8);
    const first = new Set((r.body.items as Array<{ id: number }>).map((n) => n.id));
    expect((p2.body.items as Array<{ id: number }>).some((n) => first.has(n.id))).toBe(false);

    // 排序：created_at DESC（最新的在前）——同秒插入时按 id DESC 兜底，故首个 id 应大于末个
    expect((r.body.items[0] as { id: number }).id).toBeGreaterThan((r.body.items[19] as { id: number }).id as number);
  });

  it('用例 6：pageSize 超 100 → 钳位到 100；pageSize 非法值回落默认 20', async () => {
    const r = await get('/notifications?pageSize=500', u1Cookie);
    expect(r.status).toBe(200);
    expect(r.body.pageSize).toBe(100);

    expect((await get('/notifications?pageSize=0', u1Cookie)).body.pageSize).toBe(20);
    expect((await get('/notifications?pageSize=abc', u1Cookie)).body.pageSize).toBe(20);
    expect((await get('/notifications?page=0', u1Cookie)).body.page).toBe(1);
  });

  it('用例 3：POST :id/read → 204 且 read_at 落库；unread 减 1', async () => {
    const before = (await get('/notifications', u1Cookie)).body.unread as number;
    const id = ((await get('/notifications', u1Cookie)).body.items[0] as { id: number }).id;

    expect(await readAt(id)).toBeNull();
    const r = await post(`/notifications/${id}/read`, u1Cookie);
    expect(r.status).toBe(204);

    expect(await readAt(id)).not.toBeNull();
    const after = await get('/notifications', u1Cookie);
    expect(after.body.unread).toBe(before - 1);
    // 幂等：重复已读同样 204，unread 不再变
    expect((await post(`/notifications/${id}/read`, u1Cookie)).status).toBe(204);
    expect((await get('/notifications', u1Cookie)).body.unread).toBe(before - 1);
  });

  it('用例 4：POST 他人的通知已读 → 404（不泄露存在性），且**真的没被标记**', async () => {
    const otherIds = (await ds.query(`SELECT id FROM notifications WHERE user_id=$1 ORDER BY id`, [u2Id])) as Array<{ id: number }>;
    const otherId = otherIds[0].id;

    const denied = await post(`/notifications/${otherId}/read`, u1Cookie);
    expect(denied.status).toBe(404);

    // 越权已读没有真的生效——这一条是本用例的核心：写错成「恒真行数判定」时它会变红
    expect(await readAt(otherId)).toBeNull();
    expect(await unreadOf(u2Id)).toBe(3);

    // 不存在的 id → 同样 404（与「存在但不是你的」不可区分）
    expect((await post('/notifications/999999999/read', u1Cookie)).status).toBe(404);
    // 非法 id（非整数）→ 400
    expect((await post('/notifications/abc/read', u1Cookie)).status).toBe(400);
  });

  it('用例 2：unreadOnly=true → 只回未读', async () => {
    const all = await get('/notifications', u1Cookie);
    // 用例 3 已把一条标为已读，故未读 < 总数（这是本用例的前提，先钉住）
    expect(all.body.unread as number).toBeLessThan(all.body.total as number);

    const unread = await get('/notifications?unreadOnly=true', u1Cookie);
    expect(unread.status).toBe(200);
    expect(unread.body.total).toBe(all.body.unread);
    expect((unread.body.items as Array<{ readAt: string | null }>).every((n) => n.readAt === null)).toBe(true);

    // unreadOnly=false / 省略 → 全量（不能把「省略」误判成 true）
    expect((await get('/notifications?unreadOnly=false', u1Cookie)).body.total).toBe(all.body.total);
  });

  it('用例 5：POST read-all → updated 等于本人未读数，不影响他人', async () => {
    const mineBefore = await unreadOf(u1Id);
    const theirsBefore = await unreadOf(u2Id);
    expect(mineBefore).toBeGreaterThan(0);

    const r = await post('/notifications/read-all', u1Cookie);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ updated: mineBefore });

    expect(await unreadOf(u1Id)).toBe(0);
    expect(await unreadOf(u2Id)).toBe(theirsBefore);

    // 再点一次：已无未读 → updated=0（幂等，不是恒等于行数）
    expect((await post('/notifications/read-all', u1Cookie)).body).toEqual({ updated: 0 });
  });

  it('alert 级通知照常出现在列表里（level 原样回传，不因级别被过滤或降级）', async () => {
    await seedInbox(u1Id, 1, { level: 'alert' });
    const r = await get('/notifications?unreadOnly=true', u1Cookie);
    const alerts = (r.body.items as Array<{ level: string }>).filter((n) => n.level === 'alert');
    expect(alerts).toHaveLength(1);
  });

  it('createdAt 为 ISO 字符串、readAt 未读时为 null（前端直接 new Date() 解析）', async () => {
    await post('/notifications/read-all', u1Cookie);
    const r = await get('/notifications', u1Cookie);
    const item = r.body.items[0] as { createdAt: string; readAt: string | null };
    expect(Number.isNaN(Date.parse(item.createdAt))).toBe(false);
    expect(item.readAt).not.toBeNull();
    expect(Number.isNaN(Date.parse(String(item.readAt)))).toBe(false);
  });

  it('重发：202 原样入队、非 admin 403、他人 404、无载荷 409、列表只多 canResend', async () => {
    const TOKEN = 'kbr_' + 'A'.repeat(43);
    const url = `http://192.168.9.77:8080/reviews/999?token=${TOKEN}`;
    const report = '评审编号：#999（r1）\n审查结论：通过';
    const structured = {
      kind: 'email', address: 'e2e@example.com',
      title: '代码 Review 报告：项目「it」r999 通过', body: report, url,
    };
    const structuredId = await seedNote(a1Id, '评审报告邮件未发出：it', '正文', structured);
    const legacyBody = `收件人 legacy@example.com 的评审报告邮件未能发出（email 渠道重试耗尽），请人工转达。\n\n${report}\n\n查看详情：${url}`;
    const legacyId = await seedNote(a1Id, '评审报告邮件未发出：it-legacy', legacyBody);
    const plainId = await seedNote(a1Id, '通知中心-普通', '正文');

    // 列表映射：结构化与旧文可重发、普通通知不可；响应里没有载荷列，也没有结构化载荷的地址
    const list = await get('/notifications?pageSize=100', a1Cookie);
    const byId = new Map(
      (list.body.items as Array<{ id: number; canResend: boolean }>).map((n) => [n.id, n]),
    );
    expect(byId.get(structuredId)?.canResend).toBe(true);
    expect(byId.get(legacyId)?.canResend).toBe(true);
    expect(byId.get(plainId)?.canResend).toBe(false);
    const raw = JSON.stringify(list.body);
    expect(raw).not.toContain('resend_payload');
    expect(raw).not.toContain('e2e@example.com'); // 结构化载荷不出现在响应；legacy 行正文含地址属既有兜底正文

    // 入队：真实 HTTP + 真实 RolesGuard + 真实 SQL，只把队列 add 换成 spy（不打扰真实 Redis）
    const queues = app.get(ReviewQueues);
    const add = vi.spyOn(queues.notify, 'add').mockResolvedValue({} as never);
    try {
      const r = await post(`/notifications/${structuredId}/resend`, a1Cookie);
      expect(r.status).toBe(202);
      expect(r.body).toEqual({ queued: true });
      expect(add).toHaveBeenCalledTimes(1);
      const [name, job] = add.mock.calls[0] as [string, Record<string, unknown>];
      expect(name).toBe('notify');
      expect(job).toMatchObject({
        projectId, revisions: [], resendOf: structuredId,
        email: { address: structured.address, title: structured.title, body: structured.body, url: structured.url },
      });

      // 旧通知：按正文解析出同一地址/正文/链接（标题剥掉兜底前缀）
      const r2 = await post(`/notifications/${legacyId}/resend`, a1Cookie);
      expect(r2.status).toBe(202);
      const [, job2] = add.mock.calls[1] as [string, { email: Record<string, unknown> }];
      expect(job2.email).toEqual({
        address: 'legacy@example.com', title: 'it-legacy', body: report, url,
      });
    } finally {
      add.mockRestore();
    }

    // 无载荷/无法解析 → 409；不存在 → 404；普通 user → 403；另一个 admin 重发他人行 → 404
    expect((await post(`/notifications/${plainId}/resend`, a1Cookie)).status).toBe(409);
    expect((await post('/notifications/999999999/resend', a1Cookie)).status).toBe(404);
    expect((await post(`/notifications/${structuredId}/resend`, u1Cookie)).status).toBe(403);
    expect((await post(`/notifications/${structuredId}/resend`, a2Cookie)).status).toBe(404);
  });
});
