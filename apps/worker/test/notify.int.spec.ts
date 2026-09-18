import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { QUEUE_NOTIFY, loadPlatformConfig, notifyJobId, type ChannelKind, type NotifierChannel, type RenderedMessage } from '@kb/shared';
import { NotifyProcessor } from '../src/notify/notify.processor';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

process.env.KB_PG_DB ||= 'kb_test';

/** 假渠道：只记调用，不发网络（真渠道装配由 notify-worker.service.spec 覆盖） */
function fakeChannel(kind: ChannelKind, fail?: Error) {
  const sent: Array<{ address: string; msg: RenderedMessage }> = [];
  const send = vi.fn(async (target: { address: string }, msg: RenderedMessage) => {
    if (fail) throw fail;
    sent.push({ address: target.address, msg });
  });
  return { channel: { kind, verifyConfig: () => null, send } as unknown as NotifierChannel, sent, send };
}

const only = (kind: ChannelKind, channel: NotifierChannel) => async () => new Map<ChannelKind, NotifierChannel>([[kind, channel]]);

const IMPACT = {
  level: 'symbol',
  computed_at: '2026-09-18T10:00:00.000Z',
  files: [
    {
      path: 'driver/engine.c',
      level: 'symbol',
      symbols: [{ name: 'engine_start', path: 'driver/engine.c', line: 42, kind: 'function', url: '/browse/surveillance/fgv100/driver/engine.c#L42' }],
      callers: [],
    },
  ],
};

/**
 * notify 链路集成：真实 PG(kb_test) + 真实 Redis(db15 的队列幂等语义)，不需要 svn。
 *
 * 交付物按生产装配同构注入（NotifyDeps）：`channelsOf` 是唯一被替换的面——真渠道装配
 * （主密钥解密 + createChannels）已由 notify-worker.service.spec 单独覆盖，这里要断言的是
 * 「投递了几次、写了几行、失败怎么降级」，故用假渠道记录调用。
 */
d('notify 编排（集成：真实 PG）', () => {
  let ds: DataSource;
  let queue: Queue;
  let conn: { host: string; port: number; db: number };
  let projectId: number;
  let u1: number;
  let u2: number;
  const REVS = [101, 102, 103, 104, 105];

  const inboxRows = async () =>
    (await ds.query(
      `SELECT user_id, title, body, link, level FROM notifications WHERE user_id = ANY($1) ORDER BY id`,
      [[u1, u2]],
    )) as Array<{ user_id: number; title: string; body: string; link: string | null; level: string }>;

  beforeAll(async () => {
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-notify-p','通知编排集成产品') ON CONFLICT (slug) DO NOTHING`);
    await ds.query(`DELETE FROM projects WHERE slug = 'it-notify-main'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-notify-main', '通知主项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-notify-p'`,
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-notify-main'`))[0].id;

    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-notify-u1','x','user'), ('it-notify-u2','x','user')
       ON CONFLICT (username) DO UPDATE SET role = EXCLUDED.role`,
    );
    u1 = (await ds.query(`SELECT id FROM users WHERE username='it-notify-u1'`))[0].id;
    u2 = (await ds.query(`SELECT id FROM users WHERE username='it-notify-u2'`))[0].id;

    // 订阅：u1 整项目；u2 只订阅 app/video/**，而本批次只改 driver/ 下的文件 → 不命中
    await ds.query(`DELETE FROM subscriptions WHERE user_id = ANY($1)`, [[u1, u2]]);
    await ds.query(
      `INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,''), ($3,$4,'app/video/**')`,
      [u1, projectId, u2, projectId],
    );
    // 偏好：只有 u1 配了企微地址
    await ds.query(`DELETE FROM user_notify_prefs WHERE user_id = ANY($1)`, [[u1, u2]]);
    await ds.query(`INSERT INTO user_notify_prefs (user_id, kind, address) VALUES ($1,'wecom','u1-wecom')`, [u1]);

    await ds.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]);
    for (const rev of REVS) {
      await ds.query(
        `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files, impact)
         VALUES ($1,$2,'alice','2026-09-18T10:00:00.000Z',$3,$4,$5)`,
        [projectId, rev, `r${rev} 的提交说明`, JSON.stringify(['driver/engine.c']), JSON.stringify(IMPACT)],
      );
    }
    await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]);

    // Redis db15：与其它集成用例的队列隔离（本用例只验证 jobId 幂等，不消费）
    conn = { host: cfg.redis.host, port: cfg.redis.port, db: 15 };
    queue = new Queue(QUEUE_NOTIFY, { connection: conn });
  }, 120_000);

  afterAll(async () => {
    await queue?.close().catch(() => undefined);
    if (ds) {
      await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[u1, u2]]).catch(() => undefined);
      await ds.query(`DELETE FROM subscriptions WHERE user_id = ANY($1)`, [[u1, u2]]).catch(() => undefined);
      await ds.query(`DELETE FROM user_notify_prefs WHERE user_id = ANY($1)`, [[u1, u2]]).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username IN ('it-notify-u1','it-notify-u2')`).catch(() => undefined);
      await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug='it-notify-main'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
  });

  it('端到端：5 条 commits + 2 个订阅者（整项目 / 路径不命中）→ 只通知整项目订阅者，站内信行数正确', async () => {
    const { channel, sent } = fakeChannel('wecom');
    const processor = new NotifyProcessor({ ds, channelsOf: only('wecom', channel) });
    await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[u1, u2]]);

    const r = await processor.runBatch(projectId, REVS, 'it-batch-1');

    expect(r).toMatchObject({ subscribers: 1, pushed: 1, fallbackInbox: 0, quiet: false, failures: [] });
    // 聚合：5 个 revision 只推 1 条（聚合防轰炸）
    expect(sent).toHaveLength(1);
    expect(sent[0].address).toBe('u1-wecom');
    expect(sent[0].msg.markdown).toContain('r101');
    expect(sent[0].msg.markdown).toContain('r105');
    // 影响面来自 commits.impact；符号名按 markdown 口径转义（T9：`_` 等元字符前加反斜杠）
    expect(sent[0].msg.markdown).toContain('engine\\_start');
    expect(sent[0].msg.markdown).not.toContain('主要调用方'); // callers 为空 → 整段省略，不留空段落

    const rows = await inboxRows();
    expect(rows).toHaveLength(1); // u2 路径不命中 → 不写站内信
    expect(rows[0].user_id).toBe(u1);
    expect(rows[0].level).toBe('info');
    expect(rows[0].link).toBe(`/reviews?projectId=${projectId}`);
    expect(rows[0].title).toBe('【通知主项目】5 个新提交');
    expect(rows[0].body).toBe(sent[0].msg.markdown); // 同一条聚合正文
    expect(rows[0].body.length).toBeLessThanOrEqual(1000); // 落点防御截断没被触发

    // 审计：notify/ok，字段是 T13/T19 读的口径
    const audits = await ds.query(`SELECT kind, status, detail FROM sync_events WHERE project_id=$1 ORDER BY id`, [projectId]);
    expect(audits).toHaveLength(1);
    expect(audits[0].kind).toBe('notify');
    expect(audits[0].status).toBe('ok');
    expect(audits[0].detail).toMatchObject({ batchId: 'it-batch-1', revs: 5, subscribers: 1, pushed: 1, fallbackInbox: 0, quiet: false });
  }, 120_000);

  it('hook/轮询两路合成同一批次 → 只入队一次（notifyJobId 幂等，BullMQ 不会重复执行）', async () => {
    const id = notifyJobId(projectId, 'it-batch-dup');
    const data = { projectId, revisions: REVS, batchId: 'it-batch-dup' };

    await queue.add('notify', data, { jobId: id });
    await queue.add('notify', data, { jobId: id }); // 同一批次重复投递：被 jobId 去重

    const jobs = await queue.getJobs(['waiting', 'active', 'delayed', 'completed', 'failed']);
    expect(jobs.filter((j) => j.id === id)).toHaveLength(1);
    expect(jobs.filter((j) => j.id === id)[0].data).toMatchObject({ batchId: 'it-batch-dup' });
    await (await queue.getJob(id))?.remove();
    // 不同批次 → 不同 jobId（否则后一批会被前一批的 id 吞掉）
    expect(notifyJobId(projectId, 'it-batch-dup')).not.toBe(notifyJobId(projectId, 'it-batch-2'));
  }, 120_000);

  it('渠道失败 → 站内信兜底 + sync_events 有 kind=\'notify\' status=\'error\'（不阻塞）', async () => {
    const { channel, send } = fakeChannel('wecom', new Error('企微 40013'));
    const processor = new NotifyProcessor({ ds, channelsOf: only('wecom', channel) });
    await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[u1, u2]]);
    await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]);

    const r = await processor.runBatch(projectId, [REVS[0]], 'it-batch-fail');

    expect(send).toHaveBeenCalledTimes(3); // NOTIFY_CHANNEL_RETRY
    expect(r.failures).toEqual([{ userId: u1, kind: 'wecom', error: '企微 40013' }]);
    expect(r).toMatchObject({ subscribers: 1, pushed: 0, fallbackInbox: 1 });
    // 站内信兜底：渠道失败不改变「已进收件箱」
    expect(await inboxRows()).toHaveLength(1);

    const err = await ds.query(
      `SELECT status, detail FROM sync_events WHERE project_id=$1 AND kind='notify' AND status='error' ORDER BY id`,
      [projectId],
    );
    expect(err).toHaveLength(1);
    expect(err[0].detail).toMatchObject({ phase: 'channel-failed', userId: u1, kind: 'wecom' });
    // 失败审计**不得**落到 watch 域：T5 的告警幂等闸按 kind='watch' 取最后一条（跨任务教训②）
    const watchRows = await ds.query(`SELECT id FROM sync_events WHERE project_id=$1 AND kind='watch'`, [projectId]);
    expect(watchRows).toHaveLength(0);
  }, 120_000);
});
