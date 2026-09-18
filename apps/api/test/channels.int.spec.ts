import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { SESSION_TTL_MS, createCredentialCipher, loadPlatformConfig } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';
import { ChannelTestRunner } from '../src/notifications/channel-test.runner';
import { NotificationsService } from '../src/notifications/notifications.service';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 提交给 API 的明文凭据：测试末尾会断言它们在任何响应体里都不出现 */
const WECOM_SECRET = 'WECOM_CORPSECRET_PLAINTEXT_9527';
const DING_SECRET = 'DINGTALK_APP_SECRET_PLAINTEXT_9527';
const SMTP_PASS = 'SMTP_PASSWORD_PLAINTEXT_9527';
const ALL_SECRETS = [WECOM_SECRET, DING_SECRET, SMTP_PASS];

const wecomConfig = { corpid: 'ww1234567890', corpsecret: WECOM_SECRET, agentid: '100001' };
const dingConfig = { webhook: 'https://oapi.dingtalk.com/robot/send?access_token=abc123def456', secret: DING_SECRET };
const mailConfig = { host: 'smtp.a.com', port: 465, secure: true, user: 'kb@a.com', pass: SMTP_PASS, from: 'kb@a.com' };

d('通知渠道配置 API（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let adminCookie: string;
  let userCookie: string;
  let notifier: NotificationsService;
  let pid: number;
  let missingPid: number;
  /** 所有响应体的原始 JSON 文本，用于全局「凭据不出 API」断言 */
  const bodies: string[] = [];
  const get = (p: string, c = adminCookie) =>
    request(app.getHttpServer()).get(p).set('Cookie', c).then((r) => (bodies.push(raw(r)), r));

  function raw(r: { body?: unknown; text?: string }): string {
    return typeof r.text === 'string' && r.text ? r.text : JSON.stringify(r.body ?? '');
  }
  const put = (p: string, body: unknown, c = adminCookie) =>
    request(app.getHttpServer()).put(p).set('Cookie', c).send(body as object).then((r) => (bodies.push(raw(r)), r));
  const del = (p: string, c = adminCookie) =>
    request(app.getHttpServer()).delete(p).set('Cookie', c).then((r) => (bodies.push(raw(r)), r));
  const test = (p: string, body: unknown, c = adminCookie) =>
    request(app.getHttpServer()).post(p).set('Cookie', c).send(body as object).then((r) => (bodies.push(raw(r)), r));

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
        ('it-t8-admin', $1, 'admin'), ('it-t8-user', $2, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
      [await bcrypt.hash('pw-a', 4), await bcrypt.hash('pw-u', 4)],
    );
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-t8', 'x') ON CONFLICT DO NOTHING`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-t8-proj', 'x', 'https://127.0.0.1:1/svn/x', 'ready', 'ready' FROM products WHERE slug = 'it-t8'
       ON CONFLICT DO NOTHING`,
    );
    pid = (await ds.query(`SELECT id FROM projects WHERE slug = 'it-t8-proj'`))[0].id;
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
    notifier = app.get(NotificationsService);
    // 注入假传输层：测试端点会真发，但断言的是「凭据无效 → 失败」，故绝不能打真实企微/钉钉/SMTP。
    // 假 fetch 一律回 errcode!==0（模拟凭据被拒），假 socket 一律 535。
    app.get(ChannelTestRunner).withDeps({
      fetchImpl: async () => ({
        ok: true, status: 200,
        json: async () => ({ errcode: 40013, errmsg: 'invalid corpid' }),
        text: async () => '{"errcode":40013}',
      }),
      socketFactory: () => ({
        connect: async () => ({ lines: ['220 smtp.a.com ESMTP'] }),
        write: async () => ({ lines: ['535 认证失败'] }),
        close: () => undefined,
      }),
    });
    const login = (u: string, p: string) =>
      request(app.getHttpServer()).post('/auth/login').send({ username: u, password: p });
    adminCookie = (await login('it-t8-admin', 'pw-a')).headers['set-cookie'][0].split(';')[0];
    userCookie = (await login('it-t8-user', 'pw-u')).headers['set-cookie'][0].split(';')[0];
  }, 120_000);

  afterAll(async () => {
    await ds?.query(`DELETE FROM notification_channels WHERE project_id = $1`, [pid]).catch(() => undefined);
    await ds?.query(`DELETE FROM projects WHERE id = $1`, [pid]).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username IN ('it-t8-admin','it-t8-user')`).catch(() => undefined);
    await app?.close();
    await ds?.destroy();
  });

  // —— 用例 1/6：默认形态与鉴权 ——

  it('未配置 → 三种 kind 全部返回，configured 均为 false、maskedHint 为空串', async () => {
    const r = await get(`/admin/projects/${pid}/channels`);
    expect(r.status).toBe(200);
    expect(r.body.map((c: { kind: string }) => c.kind)).toEqual(['wecom', 'dingtalk', 'email']);
    for (const c of r.body) {
      expect(c).toMatchObject({ enabled: false, maskedHint: '', configured: false });
    }
  });

  it('未登录 → 401；普通 user → 403', async () => {
    expect((await request(app.getHttpServer()).get(`/admin/projects/${pid}/channels`)).status).toBe(401);
    expect((await get(`/admin/projects/${pid}/channels`, userCookie)).status).toBe(403);
  });

  // —— 用例 2/3：写入、掩码回显与密文落库 ——

  it('PUT wecom 配置 → 200，maskedHint 含 corpid 掩码、不含 corpsecret，configured:true enabled:true', async () => {
    const r = await put(`/admin/projects/${pid}/channels/wecom`, { config: wecomConfig });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      kind: 'wecom', enabled: true, maskedHint: 'corpid=ww1***, agentid=100***', configured: true,
    });
    expect(r.body.maskedHint).not.toContain(WECOM_SECRET);
  });

  it('DB 落库的是密文：config_enc 不含明文，解密后等于提交的 JSON', async () => {
    const row = (await ds.query(
      `SELECT config_enc, config_iv, config_tag, masked_hint FROM notification_channels WHERE project_id=$1 AND kind='wecom'`,
      [pid],
    ))[0];
    expect(row).toBeDefined();
    expect(row.config_enc).not.toContain(WECOM_SECRET);
    expect(row.config_enc).not.toContain('ww1234567890');
    const plain = createCredentialCipher(process.env.KB_MASTER_KEY as string)
      .decrypt({ enc: row.config_enc, iv: row.config_iv, tag: row.config_tag });
    expect(JSON.parse(plain)).toEqual(wecomConfig);
  });

  it('agentid 允许 number，落库前统一转 string', async () => {
    await put(`/admin/projects/${pid}/channels/wecom`, { config: { ...wecomConfig, agentid: 100001 } });
    const row = (await ds.query(
      `SELECT config_enc, config_iv, config_tag FROM notification_channels WHERE project_id=$1 AND kind='wecom'`, [pid],
    ))[0];
    const plain = JSON.parse(createCredentialCipher(process.env.KB_MASTER_KEY as string)
      .decrypt({ enc: row.config_enc, iv: row.config_iv, tag: row.config_tag }));
    expect(plain.agentid).toBe('100001');
    expect(plain.corpsecret).toBe(WECOM_SECRET);
  });

  it('配置缺必要字段也照常落库（写时不校验；不可用判定在 test 发送与 worker 装配时）', async () => {
    const r = await put(`/admin/projects/${pid}/channels/dingtalk`, { config: { webhook: '' } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ kind: 'dingtalk', configured: true });
    // 未通过 verifyConfig 的配置，测试发送时以中文原因拒绝
    const t = await test(`/admin/projects/${pid}/channels/dingtalk/test`, { address: 'a' });
    expect(t.body).toEqual({ ok: false, error: '缺少 webhook' });
  });

  it('config 非对象 → 400', async () => {
    const r = await put(`/admin/projects/${pid}/channels/wecom`, { config: 'not-an-object' });
    expect(r.status).toBe(400);
  });

  it('未知 kind → 400', async () => {
    expect((await put(`/admin/projects/${pid}/channels/webhook`, { config: {} })).status).toBe(400);
  });

  it('项目不存在 → 404', async () => {
    expect((await get(`/admin/projects/${missingPid}/channels`)).status).toBe(404);
    expect((await put(`/admin/projects/${missingPid}/channels/wecom`, { config: wecomConfig })).status).toBe(404);
  });

  // —— 用例 4：UPSERT ——

  it('同 kind 二次 PUT → UPSERT 更新，唯一约束 (project_id,kind) 保持单行', async () => {
    await put(`/admin/projects/${pid}/channels/dingtalk`, { config: dingConfig });
    const r = await put(`/admin/projects/${pid}/channels/dingtalk`, {
      config: { ...dingConfig, webhook: 'https://oapi.dingtalk.com/robot/send?access_token=zzz999zzz' }, enabled: false,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ kind: 'dingtalk', enabled: false, configured: true });
    const rows = await ds.query(
      `SELECT count(*)::int AS n FROM notification_channels WHERE project_id=$1 AND kind='dingtalk'`, [pid],
    );
    expect(rows[0].n).toBe(1);
    // enabled 省略时保持原值
    const keep = await put(`/admin/projects/${pid}/channels/dingtalk`, { config: dingConfig });
    expect(keep.body.enabled).toBe(false);
  });

  // —— 用例 7：测试发送 ——

  it('POST :kind/test 未配置该渠道 → { ok:false, error:"未配置该渠道" }', async () => {
    const r = await test(`/admin/projects/${pid}/channels/email/test`, { address: 'a@b.com' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: false, error: '未配置该渠道' });
  });

  it('POST :kind/test 已配置但凭据无效 → { ok:false, error }（真发一条，假传输层回 errcode!==0）', async () => {
    await put(`/admin/projects/${pid}/channels/wecom`, { config: wecomConfig });
    const r = await test(`/admin/projects/${pid}/channels/wecom/test`, { address: 'zhangsan' });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(false);
    // 错误信息来自渠道实现（带 errcode/errmsg），且不含 corpsecret
    expect(r.body.error).toContain('40013');
    expect(r.body.error).not.toContain(WECOM_SECRET);
  });

  it('POST :kind/test 已配置且投递成功 → { ok:true }', async () => {
    await put(`/admin/projects/${pid}/channels/wecom`, { config: wecomConfig });
    // 换成「取 token + 发消息都成功」的假 fetch
    app.get(ChannelTestRunner).withDeps({
      fetchImpl: async (url: string) => ({
        ok: true, status: 200,
        json: async () => (String(url).includes('/gettoken')
          ? { errcode: 0, access_token: 'TOK', expires_in: 7200 }
          : { errcode: 0, errmsg: 'ok' }),
        text: async () => '{}',
      }),
    });
    const r = await test(`/admin/projects/${pid}/channels/wecom/test`, { address: 'zhangsan' });
    expect(r.body).toEqual({ ok: true });
  });

  // —— 站内信：不是「渠道之一」而是永远写入的落点（design §3.6） ——

  it('未配地址/未配渠道时站内信仍写入（write 直接落库，不依赖任何渠道）', async () => {
    const uid = (await ds.query(`SELECT id FROM users WHERE username='it-t8-admin'`))[0].id;
    const before = (await ds.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id=$1`, [uid]))[0].n;
    const id = await notifier.write(uid, pid, '未配渠道的提交', '正文', '/review/1', 'info');
    expect(id).toBeGreaterThan(0);
    const rows = await ds.query(`SELECT user_id, project_id, title, body, link, level FROM notifications WHERE id=$1`, [id]);
    expect(rows[0]).toMatchObject({ user_id: uid, project_id: pid, title: '未配渠道的提交', body: '正文', link: '/review/1', level: 'info' });
    const after = (await ds.query(`SELECT count(*)::int AS n FROM notifications WHERE user_id=$1`, [uid]))[0].n;
    expect(after).toBe(before + 1);
  });

  it('渠道投递失败后站内信仍写入（降级路径：失败的 send 不影响站内信落库）', async () => {
    const uid = (await ds.query(`SELECT id FROM users WHERE username='it-t8-admin'`))[0].id;
    // 假 fetch 回 errcode!==0 → 测试发送失败
    app.get(ChannelTestRunner).withDeps({
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ errcode: 40013, errmsg: 'invalid' }), text: async () => '{}' }),
    });
    const failed = await test(`/admin/projects/${pid}/channels/wecom/test`, { address: 'zhangsan' });
    expect(failed.body.ok).toBe(false);
    // 上层据此降级站内信：站内信写入必须成功
    const id = await notifier.write(uid, pid, '渠道失败降级', '正文', null, 'alert');
    expect(id).toBeGreaterThan(0);
    const row = (await ds.query(`SELECT level FROM notifications WHERE id=$1`, [id]))[0];
    expect(row.level).toBe('alert');
  });

  it('writeToAdmins 广播给全部管理员，返回写入行数', async () => {
    const n = await notifier.writeToAdmins(pid, '广播', '正文', null, 'info');
    const admins = (await ds.query(`SELECT count(*)::int AS n FROM users WHERE role='admin'`))[0].n;
    expect(n).toBe(admins);
    expect(n).toBeGreaterThanOrEqual(1);
  });

  // —— 用例 5：删除 ——

  it('DELETE → 204 且行被删除', async () => {
    await put(`/admin/projects/${pid}/channels/email`, { config: mailConfig });
    const r = await del(`/admin/projects/${pid}/channels/email`);
    expect(r.status).toBe(204);
    const rows = await ds.query(
      `SELECT count(*)::int AS n FROM notification_channels WHERE project_id=$1 AND kind='email'`, [pid],
    );
    expect(rows[0].n).toBe(0);
    // 删除后回到未配置形态
    const list = await get(`/admin/projects/${pid}/channels`);
    expect(list.body.find((c: { kind: string }) => c.kind === 'email')).toMatchObject({ configured: false, maskedHint: '' });
  });

  it('DELETE 未配置的 kind → 幂等 204', async () => {
    expect((await del(`/admin/projects/${pid}/channels/email`)).status).toBe(204);
  });

  // —— 用例 8：凭据不出 API（全局，最后跑） ——

  it('全部响应体不含任何提交过的 secret，也不含密文三元组字段名', () => {
    const joined = bodies.join('\n');
    expect(joined.length).toBeGreaterThan(0);
    for (const s of ALL_SECRETS) expect(joined).not.toContain(s);
    for (const f of ['config_enc', 'configEnc', 'config_iv', 'config_iv', 'config_tag', 'configTag']) {
      expect(joined).not.toContain(f);
    }
  });
});
