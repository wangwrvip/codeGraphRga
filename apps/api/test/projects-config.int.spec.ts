import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { Redis } from 'ioredis';
import { createDataSource } from '@kb/db';
import {
  HOOK_WAKE_KEY_PREFIX, SESSION_TTL_MS, createCredentialCipher, loadPlatformConfig,
} from '@kb/shared';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';

/**
 * 项目级配置 API（T22）集成用例。
 *
 * 每条用例都断言**真值**：落库后的 DB 行、响应字段、HTTP 状态码——不断言「响应里出现过某个词」。
 * 反向用例一律同时断言「DB 值没被改动」，否则「400」只能说明请求被拒，不能说明没写坏数据。
 */
const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

const MASTER_KEY = Buffer.alloc(32, 23).toString('base64');
/** 管理员提供的 hook token（长度 ≥ 16）；掩码按「前 2 后 2」推得 'kb***23'，用例里写死字面量而非调产品函数 */
const TOKEN = 'kb-it-hook-token-0123';
const TOKEN_MASKED = 'kb***23';

d('管理端：项目级配置读写（PATCH /admin/projects/:id，集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let redis: Redis;
  let adminCookie: string;
  let userCookie: string;
  let pid: number;
  let adminId: number;
  let userId: number;
  const tmp = mkdtempSync(join(tmpdir(), 'kb-pcfg-'));

  const patch = (body: Record<string, unknown>) =>
    request(app.getHttpServer()).patch(`/admin/projects/${pid}`).set('Cookie', adminCookie).send(body);

  /** 直接读 DB 行：所有「落库/未被改动」的断言都走这里，避免只信响应 */
  const row = async (): Promise<Record<string, unknown>> =>
    (await ds.query(`SELECT * FROM projects WHERE id=$1`, [pid]))[0];

  /** 本项目已落的 `project-admin` 审计行数：用于断言「状态未变则零审计」（count(*) 经 pg 回来是字符串，归一为 number） */
  const auditCount = async (): Promise<number> =>
    Number(((await ds.query(
      `SELECT count(*) AS n FROM sync_events WHERE project_id=$1 AND kind='project-admin'`, [pid],
    ))[0] as { n: string }).n);

  /**
   * 断言「400 来自**校验层**，且拒的正是这个字段」。
   *
   * 只断言状态码 400 是不够的：全局 ValidationPipe 的 `whitelist` 会把未声明的字段剥掉，
   * 于是 service 的「无可更新字段」也会回 400 —— 那样即使 DTO 上一条约束都没有，
   * 用例照样绿。校验层的 400 是 Nest 的 `message: string[]`，service 的是单个字符串，
   * 这里按这个差别把两者分开。
   */
  const expectRejected = (r: { status: number; body: { message?: unknown } }, field: string): void => {
    expect(r.status, `${field} 应为 400`).toBe(400);
    expect(Array.isArray(r.body.message), `${field} 的 400 必须来自校验层（message 应为数组）`).toBe(true);
    expect((r.body.message as string[]).join(' | '), `${field} 的报错应点名该字段`).toContain(field);
  };

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 只读铁律：夹具一律落临时目录
    process.env.KB_MASTER_KEY = MASTER_KEY;
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    const bcrypt = (await import('bcryptjs')).default;
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('pc', $1, 'admin'), ('pu9', $2, 'user')
      ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash`,
      [await bcrypt.hash('pw1', 4), await bcrypt.hash('pw2', 4)]);
    adminId = (await ds.query(`SELECT id FROM users WHERE username='pc'`))[0].id;
    userId = (await ds.query(`SELECT id FROM users WHERE username='pu9'`))[0].id;
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-pcfg', '集成产品') ON CONFLICT DO NOTHING`);
    await ds.query(`DELETE FROM projects WHERE slug='it-pcfg-1'`);
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
      SELECT id, 'it-pcfg-1', '配置项目', 'file:///tmp/kb-pcfg-fake', 'ready', 'ready' FROM products WHERE slug='it-pcfg'`);
    pid = (await ds.query(`SELECT id FROM projects WHERE slug='it-pcfg-1'`))[0].id;

    redis = new Redis(cfg.redis.port, cfg.redis.host);
    app = await NestFactory.create(AppModule, { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();
    const login = async (u: string, p: string) => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
      return r.headers['set-cookie'][0].split(';')[0] as string;
    };
    adminCookie = await login('pc', 'pw1');
    userCookie = await login('pu9', 'pw2');
  }, 120_000);

  afterAll(async () => {
    const keys = await redis?.keys(`${HOOK_WAKE_KEY_PREFIX}*`).catch(() => []);
    if (keys?.length) await redis.del(...keys).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE slug='it-pcfg-1'`).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug='it-pcfg'`).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await redis?.quit().catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  it('PATCH 全部配置字段 → 200，响应按值回显且 DB 行逐列落下真值', async () => {
    const r = await patch({
      watchIntervalSec: 120,
      quietHours: { from: '22:00', to: '07:30', tz: 'Asia/Shanghai' },
      autoReview: true,
      defaultReviewerIds: [adminId, userId],
      reviewTimeoutHours: 24,
      reviewEscalateHours: 48,
      aiReviewEnabled: true,
      aiEngine: 'claude-headless',
      llmSummaryEnabled: true,
      hookToken: TOKEN,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      id: pid,
      watchIntervalSec: 120,
      quietHours: { from: '22:00', to: '07:30', tz: 'Asia/Shanghai' },
      autoReview: true,
      defaultReviewerIds: [adminId, userId],
      reviewTimeoutHours: 24,
      reviewEscalateHours: 48,
      aiReviewEnabled: true,
      aiEngine: 'claude-headless',
      llmSummaryEnabled: true,
      hookTokenMasked: TOKEN_MASKED,
    });

    const r0 = await row();
    expect(r0.watch_interval_sec).toBe(120);
    expect(r0.quiet_hours).toEqual({ from: '22:00', to: '07:30', tz: 'Asia/Shanghai' });
    expect(r0.auto_review).toBe(true);
    expect(r0.default_reviewer_ids).toEqual([adminId, userId]);
    expect(r0.review_timeout_hours).toBe(24);
    expect(r0.review_escalate_hours).toBe(48);
    expect(r0.ai_review_enabled).toBe(true);
    expect(r0.ai_engine).toBe('claude-headless');
    expect(r0.llm_summary_enabled).toBe(true);
  });

  it('hookToken 以 AES-256-GCM 三元组落库（可用平台主密钥解回原值），响应只有掩码', async () => {
    const r0 = await row();
    expect(r0.hook_token_enc).toBeTruthy();
    expect(r0.hook_token_iv).toBeTruthy();
    expect(r0.hook_token_tag).toBeTruthy();
    expect(String(r0.hook_token_enc)).not.toContain(TOKEN);
    expect(r0.hook_token_masked).toBe(TOKEN_MASKED);
    // 密文必须能解回原值：否则「加密落库」可能只是存了一坨无法使用的垃圾
    expect(createCredentialCipher(MASTER_KEY).decrypt({
      enc: r0.hook_token_enc as string, iv: r0.hook_token_iv as string, tag: r0.hook_token_tag as string,
    })).toBe(TOKEN);

    const got = await request(app.getHttpServer()).get(`/admin/projects/${pid}`).set('Cookie', adminCookie);
    const listed = await request(app.getHttpServer()).get('/admin/projects').set('Cookie', adminCookie);
    const patched = await patch({ watchIntervalSec: 120 });   // PATCH 响应也是投影，一并钉住
    const one = (listed.body as { id: number }[]).find((p) => p.id === pid);
    expect(one).toBeTruthy();
    for (const [label, body] of [['详情', got.body], ['列表项', one], ['PATCH 响应', patched.body]] as const) {
      // 只有掩码这一个 hook 字段能出去；密文三列（*Enc/*Iv/*Tag）与明文一律不出现
      expect(Object.keys(body).filter((k) => /hook/i.test(k)), `${label} 只该有 hookTokenMasked`).toEqual(['hookTokenMasked']);
      expect(Object.keys(body).filter((k) => /(Enc|Iv|Tag)$/.test(k)), `${label} 不该下发密文列`).toEqual([]);
      expect(body.hookTokenMasked, label).toBe(TOKEN_MASKED);
      expect(JSON.stringify(body), label).not.toContain(TOKEN);
    }
  });

  it('配置的 token 立即生效：hook 端点 202；清除后（传 null）三列置空、端点恢复 404', async () => {
    const wakeKey = `${HOOK_WAKE_KEY_PREFIX}${pid}`;
    await redis.del(wakeKey);
    const before = await request(app.getHttpServer()).post(`/hooks/svn/${pid}`).set('X-KB-Hook-Token', TOKEN);
    expect(before.status).toBe(202);                       // 夹具非空：先证明这个 token 真的能用
    expect(await redis.get(wakeKey)).toBe('1');

    const cleared = await patch({ hookToken: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.hookTokenMasked).toBeNull();

    const r1 = await row();
    expect(r1.hook_token_enc).toBeNull();
    expect(r1.hook_token_iv).toBeNull();
    expect(r1.hook_token_tag).toBeNull();
    expect(r1.hook_token_masked).toBeNull();

    await redis.del(wakeKey);
    const after = await request(app.getHttpServer()).post(`/hooks/svn/${pid}`).set('X-KB-Hook-Token', TOKEN);
    expect(after.status).toBe(404);                        // 清掉之后原 token 不再放行
    expect(await redis.get(wakeKey)).toBeNull();
  });

  it('watchIntervalSec 钳位到 [10, 86400]：5 → 10，999999 → 86400，null → 回落（NULL）', async () => {
    const low = await patch({ watchIntervalSec: 5 });
    expect(low.status).toBe(200);
    expect(low.body.watchIntervalSec).toBe(10);
    expect((await row()).watch_interval_sec).toBe(10);

    const high = await patch({ watchIntervalSec: 999_999 });
    expect(high.status).toBe(200);
    expect(high.body.watchIntervalSec).toBe(86_400);
    expect((await row()).watch_interval_sec).toBe(86_400);

    const reset = await patch({ watchIntervalSec: null });
    expect(reset.status).toBe(200);
    expect(reset.body.watchIntervalSec).toBeNull();
    expect((await row()).watch_interval_sec).toBeNull();
  });

  it('aiEngine 合法值照常落库（约束不是「一律拒绝」）', async () => {
    const r = await patch({ aiEngine: 'llm-rag' });
    expect(r.status).toBe(200);
    expect(r.body.aiEngine).toBe('llm-rag');
    expect((await row()).ai_engine).toBe('llm-rag');
  });

  it('aiEngine 未知名 → 400（且是校验层拒的），DB 里的取值一字未动（交接 1：未知名会让 T19 的降级判据失效）', async () => {
    const before = (await row()).ai_engine;
    expect(before).toBe('llm-rag');        // 夹具非空，否则「未被改动」是空断言
    for (const bad of ['llm-rag-v2', '', 'claude-headless-v2']) {
      expectRejected(await patch({ aiEngine: bad }), 'aiEngine');
    }
    expect((await row()).ai_engine).toBe('llm-rag');
  });

  it('非法值一律 400 且不落库：hookToken 过短 / quietHours 格式错 / 布尔传 null / 时限为 0 / 间隔小数 / 评审人非整数', async () => {
    // 先放一份合法配置，作为「未被改动」的基准
    const seed = await patch({
      hookToken: TOKEN, quietHours: { from: '22:00', to: '07:30', tz: 'Asia/Shanghai' },
      autoReview: true, reviewTimeoutHours: 24, watchIntervalSec: 120, defaultReviewerIds: [adminId],
    });
    expect(seed.status).toBe(200);
    const before = await row();

    const bads: [string, Record<string, unknown>][] = [
      ['hookToken', { hookToken: 'a'.repeat(15) }],
      ['hookToken', { hookToken: 12345678901234567 }],
      ['quietHours', { quietHours: { from: '25:00', to: '07:30', tz: 'Asia/Shanghai' } }],
      ['quietHours', { quietHours: { from: '22:00', to: '07:30' } }],
      ['quietHours', { quietHours: '22:00-07:30' }],
      // N-5：拼错的 IANA 时区必须 400。放行的话 worker 会**静默**退化成按 UTC 判定，
      // 22:00–07:00 变成北京时间 06:00–15:00 静默，正好吞掉整个工作日且无人知晓。
      ['quietHours', { quietHours: { from: '22:00', to: '07:30', tz: 'Asia/Shangai' } }],
      ['quietHours', { quietHours: { from: '22:00', to: '07:30', tz: '北京' } }],
      ['autoReview', { autoReview: null }],
      ['aiReviewEnabled', { aiReviewEnabled: 'true' }],
      ['reviewTimeoutHours', { reviewTimeoutHours: 0 }],
      ['reviewEscalateHours', { reviewEscalateHours: -1 }],
      ['watchIntervalSec', { watchIntervalSec: 12.5 }],
      ['defaultReviewerIds', { defaultReviewerIds: ['1'] }],
      ['aiEngine', { aiEngine: null }],
    ];
    for (const [field, body] of bads) {
      expectRejected(await patch(body), field);
    }

    const after = await row();
    for (const col of ['hook_token_enc', 'hook_token_iv', 'hook_token_tag', 'hook_token_masked',
      'quiet_hours', 'auto_review', 'review_timeout_hours', 'watch_interval_sec', 'default_reviewer_ids']) {
      expect(after[col], `${col} 不该被非法请求改动`).toEqual(before[col]);
    }
    // 过短的 token 被拒后，原 token 仍然可用（400 没有把已有凭据弄坏）
    const hook = await request(app.getHttpServer()).post(`/hooks/svn/${pid}`).set('X-KB-Hook-Token', TOKEN);
    expect(hook.status).toBe(202);
  });

  it('只发新字段时既有字段不被清空/覆盖（既有 SET 分支行为不变）', async () => {
    const before = await row();
    const r = await patch({ watchIntervalSec: 30 });
    expect(r.status).toBe(200);
    const after = await row();
    expect(after.watch_interval_sec).toBe(30);
    expect(after.name).toBe(before.name);
    expect(after.svn_url).toBe(before.svn_url);
    expect(after.auto_review).toBe(before.auto_review);
    expect(after.ai_engine).toBe(before.ai_engine);
  });

  it('name/svnUrl 与配置字段可同时更新（追加分支与既有分支共存）', async () => {
    const r = await patch({ name: '配置项目（改名）', svnUrl: 'https://svn.example/renamed', autoReview: false });
    expect(r.status).toBe(200);
    const after = await row();
    expect(after.name).toBe('配置项目（改名）');
    expect(after.svn_url).toBe('https://svn.example/renamed');
    expect(after.auto_review).toBe(false);
  });

  it('user 角色 PATCH（名单外）→ 404 与「项目不存在」同形且无副作用（project-admin-delegation）', async () => {
    const before = (await row()).watch_interval_sec;
    expect(before).toBe(30);   // 夹具非空
    const r = await request(app.getHttpServer()).patch(`/admin/projects/${pid}`)
      .set('Cookie', userCookie).send({ watchIntervalSec: 999, autoReview: true });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ statusCode: 404, message: '项目不存在' });
    expect((await row()).watch_interval_sec).toBe(30);
    expect((await row()).auto_review).toBe(false);
  });

  it('空 body → 400「无可更新字段」（既有守卫不变）', async () => {
    const r = await patch({});
    expect(r.status).toBe(400);
  });

  // —— project-disable Task 2.4：停用/恢复 + 字段分级 + 校验层 ——
  // 状态推进式排列：停用 → 幂等 → 重复停用零审计 → 重复恢复零审计 → 带 reason 停用 → 恢复 → 非 admin 整体拒绝 → 两条校验层用例。
  it('admin 停用 → disabled_at 落库、disabledAt 回显、审计行 project-admin/disable 带 actor，无 reason 键', async () => {
    const t0 = new Date().toISOString();
    const r = await patch({ disabled: true });
    expect(r.status).toBe(200);
    expect(typeof r.body.disabledAt).toBe('string');
    const db = await row();
    expect(db.disabled_at).not.toBeNull();
    expect(new Date(db.disabled_at as string).toISOString() >= t0).toBe(true);
    const ev = (await ds.query(
      `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 AND kind='project-admin' ORDER BY id DESC LIMIT 1`, [pid],
    )) as Array<{ kind: string; status: string; detail: Record<string, unknown> }>;
    expect(ev[0].kind).toBe('project-admin');
    expect(ev[0].status).toBe('ok');
    expect(ev[0].detail.action).toBe('disable');
    expect(ev[0].detail.actor).toMatchObject({ id: adminId, username: 'pc', role: 'admin' });   // 该 spec 的 admin 夹具用户名见 beforeAll
    expect('reason' in ev[0].detail).toBe(false);
  });

  it('重复停用不刷新时刻（幂等由 COALESCE 给出）', async () => {
    // timestamptz 经 pg 回来是 Date 实例：两次查询各得一个**不同**的对象，
    // 裸 toBe 比的是对象同一性（Object.is）⇒ 恒假。归一成 ISO 串比「同一时刻」。
    const t1 = new Date((await row()).disabled_at as string).toISOString();
    expect((await patch({ disabled: true })).status).toBe(200);
    expect(new Date((await row()).disabled_at as string).toISOString()).toBe(t1);
  });

  it('重复停用不追加审计行（应用层变更检测：状态未变 ⇒ 不写 project-admin）', async () => {
    // 前置：上一条用例把项目留在「已停用」态（本用例依赖该状态，勿重排）
    expect((await row()).disabled_at).not.toBeNull();
    const t1 = new Date((await row()).disabled_at as string).toISOString();
    const before = await auditCount();
    expect((await patch({ disabled: true })).status).toBe(200);   // 幂等：仍 200（规格要求「请求成功」）
    expect(await auditCount()).toBe(before);                      // 但不再追加审计行（无重复副作用）
    expect(new Date((await row()).disabled_at as string).toISOString()).toBe(t1);
  });

  it('对启用中项目恢复不写虚假 restore 行（应用层变更检测：状态未变 ⇒ 不写 project-admin）', async () => {
    // 先做一次**真实**恢复：此刻项目已停用 ⇒ 状态真变，写一条 restore
    const before = await auditCount();
    expect((await patch({ disabled: false })).status).toBe(200);
    expect(await auditCount()).toBe(before + 1);
    expect((await row()).disabled_at).toBeNull();
    // 再恢复一次：什么都没发生 ⇒ 不得写第二条 restore（此前会落一条虚假的 action:'restore'）
    const afterReal = await auditCount();
    expect((await patch({ disabled: false })).status).toBe(200);
    expect(await auditCount()).toBe(afterReal);
    expect((await row()).disabled_at).toBeNull();
  });

  it('带 reason 停用（启用中 → 停用）→ reason 只进审计 detail，projects 无 reason 列', async () => {
    await patch({ disabled: false });                       // 防御式前置：前序用例已把项目留在启用中，此调用通常为 no-op；本次真实迁移是下面那次停用
    expect((await row()).disabled_at).toBeNull();
    expect((await patch({ disabled: true, disabledReason: '产品 EOL，不再维护' })).status).toBe(200);
    const ev = (await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='project-admin' ORDER BY id DESC LIMIT 1`, [pid],
    )) as Array<{ detail: Record<string, unknown> }>;
    expect(ev[0].detail.reason).toBe('产品 EOL，不再维护');
  });

  it('恢复 → disabled_at 置 NULL，审计 action=restore', async () => {
    expect((await patch({ disabled: false })).status).toBe(200);
    expect((await row()).disabled_at).toBeNull();
    const ev = (await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='project-admin' ORDER BY id DESC LIMIT 1`, [pid],
    )) as Array<{ detail: Record<string, unknown> }>;
    expect(ev[0].detail.action).toBe('restore');
  });

  it('项目管理员提交 disabled → 403 整体拒绝、disabled_at 不变', async () => {
    await patch({ disabled: true });
    const before = new Date((await row()).disabled_at as string).toISOString();
    // pu9 本不在 project_user_access 名单内（同文件「user 角色 PATCH（名单外）→ 404」用例即证）：
    // 直接 PATCH 会先被 ProjectAccessGuard 拦成 404，永远到不了 projects.service 的角色闸门（403）。
    // 故本用例自备授权：只授 (pid, userId) 一条，用完即删——放进 beforeAll 会破坏那条 404 用例。
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [pid, userId],
    );
    try {
      const r = await request(app.getHttpServer()).patch(`/admin/projects/${pid}`)
        .set('Cookie', userCookie).send({ disabled: false, watchIntervalSec: 999 });
      expect(r.status).toBe(403);
    } finally {
      await ds.query(`DELETE FROM project_user_access WHERE project_id=$1 AND user_id=$2`, [pid, userId]);
    }
    expect(new Date((await row()).disabled_at as string).toISOString()).toBe(before);   // 整体拒绝：同请求的配置字段也没落库
    expect((await row()).watch_interval_sec ?? null).not.toBe(999);
  });

  it('disabledReason 超过 200 字符 → 400 来自校验层（message 为数组且点名该字段）', async () => {
    expectRejected(await patch({ disabled: true, disabledReason: 'x'.repeat(201) }), 'disabledReason');
  });

  it('disabled 传非布尔 → 400 来自校验层', async () => {
    expectRejected(await patch({ disabled: 'yes' }), 'disabled');
    // 末条用例：把项目恢复成启用态，避免污染同文件其它断言（上面 403 用例把项目停在停用态）
    expect((await patch({ disabled: false })).status).toBe(200);
  });
});
