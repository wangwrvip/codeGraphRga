import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import {
  QUEUE_REVIEW_TIMEOUT,
  REVIEW_DEFAULT_TIMEOUT_HOURS,
  loadPlatformConfig,
  reviewTimeoutJobId,
  type AiReviewJobData,
  type NotifyJobData,
} from '@kb/shared';
import { NotifyProcessor, dispatchNotifyJob } from '../src/notify/notify.processor';
import { AI_REVIEW_JOB_NAME, ReviewProcessor } from '../src/review/review.processor';
import { TimeoutProcessor } from '../src/review/timeout.processor';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

process.env.KB_PG_DB ||= 'kb_test';

/** 队列隔离：本文件只验证 jobId/delay 与幂等语义，不消费；db15 与其它集成用例分开 */
const REDIS_DB = 15;

/**
 * 评审链路集成（真实 PG + 真实 Redis）：自动建评审 / 路由 / 指派通知 / 超时提醒。
 *
 * 交付物按生产装配同构注入（`ReviewDeps` / `TimeoutDeps`）：`notify` 用**真实** NotifyProcessor
 * 但 `channelsOf` 恒为空 Map——本文件要断言的是「谁收到了站内信、写了几行、状态有没有被动过」，
 * 渠道投递本身已由 notify.int.spec / notify.processor.spec 覆盖。
 */
d('评审自动创建、路由、超时提醒（集成：真实 PG + Redis）', () => {
  let ds: DataSource;
  let conn: { host: string; port: number; db: number };
  let timeoutQueue: Queue;
  let notify: NotifyProcessor;
  let projectId: number;
  let ra: number;      // 路由规则指定的评审人
  let rb: number;      // 项目默认评审人
  let admin: number;   // 升级提醒的收件人
  let author: number;  // 提交人（commits.author 与 users.username 精确匹配）

  /** 站内信行（本文件只关心「谁、标题、正文、链接、级别」） */
  const inboxRows = async (): Promise<Array<{ user_id: number; title: string; body: string; link: string | null; level: string }>> =>
    (await ds.query(
      `SELECT user_id, title, body, link, level FROM notifications WHERE user_id = ANY($1) ORDER BY id`,
      [[ra, rb, admin, author]],
    )) as never;

  /** 本项目的审计行（本链路的 kind 一律 'review'） */
  const auditRows = async (): Promise<Array<{ kind: string; status: string; detail: Record<string, unknown> }>> =>
    (await ds.query(`SELECT kind, status, detail FROM sync_events WHERE project_id=$1 ORDER BY id`, [projectId])) as never;

  const reviewRow = async (revision: number): Promise<Record<string, unknown> | undefined> =>
    (await ds.query(`SELECT * FROM reviews WHERE project_id=$1 AND revision=$2`, [projectId, revision]))[0];

  const resetInbox = async (): Promise<void> => {
    await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[ra, rb, admin, author]]);
  };

  const setProject = async (patch: {
    autoReview?: boolean;
    defaultReviewerIds?: number[] | null;
    timeoutHours?: number | null;
    escalateHours?: number | null;
    aiEnabled?: boolean;
  }): Promise<void> => {
    await ds.query(
      `UPDATE projects SET auto_review=$2, default_reviewer_ids=$3, review_timeout_hours=$4, review_escalate_hours=$5,
                           ai_review_enabled=$6, ai_engine='llm-rag'
        WHERE id=$1`,
      [
        projectId,
        patch.autoReview ?? true,
        patch.defaultReviewerIds === undefined ? [rb] : patch.defaultReviewerIds,
        patch.timeoutHours === undefined ? 24 : patch.timeoutHours,
        patch.escalateHours === undefined ? 24 : patch.escalateHours,
        patch.aiEnabled ?? true,
      ],
    );
  };

  const addCommit = async (revision: number, files: string[], who = 'it-t13-author'): Promise<void> => {
    await ds.query(
      `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
       VALUES ($1,$2,$3,'2026-09-18T10:00:00.000Z',$4,$5)
       ON CONFLICT (project_id, revision) DO UPDATE SET changed_files = EXCLUDED.changed_files, author = EXCLUDED.author`,
      [projectId, revision, who, `r${revision} 的提交说明`, JSON.stringify(files)],
    );
  };

  const addRoute = async (pattern: string, reviewerIds: number[], priority: number): Promise<void> => {
    await ds.query(
      `INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1,$2,$3,$4)`,
      [projectId, pattern, reviewerIds, priority],
    );
  };

  const processor = (aiQueue: Queue<AiReviewJobData> | null = null): ReviewProcessor =>
    new ReviewProcessor({ ds, notify, timeoutQueue: timeoutQueue as never, aiQueue });

  beforeAll(async () => {
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-t13-p','评审集成产品') ON CONFLICT (slug) DO NOTHING`);
    await ds.query(`DELETE FROM projects WHERE slug = 'it-t13-main'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-t13-main', '评审主项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-t13-p'`,
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-t13-main'`))[0].id;

    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-t13-ra','x','user'), ('it-t13-rb','x','user'), ('it-t13-author','x','user'), ('it-t13-admin','x','admin')
       ON CONFLICT (username) DO UPDATE SET role = EXCLUDED.role`,
    );
    const idOf = async (u: string): Promise<number> => (await ds.query(`SELECT id FROM users WHERE username=$1`, [u]))[0].id;
    ra = await idOf('it-t13-ra');
    rb = await idOf('it-t13-rb');
    author = await idOf('it-t13-author');
    admin = await idOf('it-t13-admin');

    conn = { host: cfg.redis.host, port: cfg.redis.port, db: REDIS_DB };
    timeoutQueue = new Queue(QUEUE_REVIEW_TIMEOUT, { connection: conn });
    // 真渠道装配已由 notify-worker.service.spec 覆盖：这里恒为空 Map → 只走站内信
    notify = new NotifyProcessor({ ds, channelsOf: async () => new Map(), llm: null });
  }, 180_000);

  afterAll(async () => {
    await timeoutQueue?.close().catch(() => undefined);
    if (ds) {
      await ds.query(`DELETE FROM subscriptions WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[ra, rb, admin, author]]).catch(() => undefined);
      await ds.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug='it-t13-main'`).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username LIKE 'it-t13-%'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
  });

  beforeEach(async () => {
    for (const j of await timeoutQueue.getJobs(['delayed', 'waiting', 'active', 'completed', 'failed'])) {
      await j.remove().catch(() => undefined);
    }
    await resetInbox();
    await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]);
    await setProject({});
  });

  // —— ① 自动建评审 + 路由 ——

  it('auto_review=true + 路由命中 → 建 pending 评审、assignee_ids 为规则指定人、评审人收到站内信', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(201, ['driver/a.c']);

    const r = await processor().runBatch(projectId, [201], 'b-t13-1');

    expect(r.skipped).toBe(false);
    expect(r.created).toHaveLength(1);
    expect(r.existing).toEqual([]);
    const row = await reviewRow(201);
    expect(row).toMatchObject({
      status: 'pending',
      assignee_ids: [ra],
      default_reviewer_ids: [rb], // 项目默认评审人的快照：事后能回答「当时为什么指派给这些人」
      ai_state: 'pending',
      ai_engine: 'llm-rag',
    });
    const inbox = await inboxRows();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ user_id: ra, level: 'info', link: `/reviews/${String(row!.id)}` });
    expect(inbox[0].title).toContain('评审主项目');
    expect(inbox[0].body).toContain('r201');
  }, 120_000);

  it('auto_review=true + 都不命中 → 用 projects.default_reviewer_ids；default 为 NULL → assignee_ids 为空数组（不报错）', async () => {
    await addRoute('app/**', [ra], 10);
    await addCommit(202, ['driver/b.c']);

    await processor().runBatch(projectId, [202], 'b-t13-2a');
    expect((await reviewRow(202))!.assignee_ids).toEqual([rb]);
    expect((await inboxRows()).map((i) => i.user_id)).toEqual([rb]);

    // 默认评审人未配置：不指派任何人，但评审本身照建（不因缺配置把这条待评审一起丢了）
    await setProject({ defaultReviewerIds: null });
    await addCommit(203, ['driver/c.c']);
    const r = await processor().runBatch(projectId, [203], 'b-t13-2b');

    expect(r.created).toHaveLength(1);
    expect((await reviewRow(203))!.assignee_ids).toEqual([]);
    expect((await inboxRows()).map((i) => i.user_id)).toEqual([rb]); // 没有人新增
  }, 120_000);

  it("auto_review=false → 不建评审，审计 review/info{reason:'auto_review_disabled'}", async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(204, ['driver/a.c']);
    await setProject({ autoReview: false });

    const r = await processor().runBatch(projectId, [204], 'b-t13-3');

    expect(r).toEqual({ created: [], existing: [], skipped: true });
    expect(await reviewRow(204)).toBeUndefined();
    expect(await inboxRows()).toHaveLength(0);
    const audits = await auditRows();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ kind: 'review', status: 'info' });
    expect(audits[0].detail).toMatchObject({ reason: 'auto_review_disabled', batchId: 'b-t13-3' });
  }, 120_000);

  it('同一 revision 重复跑 → ON CONFLICT DO NOTHING：仍只有 1 条评审、指派通知只发 1 次', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(205, ['driver/a.c']);

    const first = await processor().runBatch(projectId, [205], 'b-t13-4a');
    const second = await processor().runBatch(projectId, [205], 'b-t13-4b');

    expect(first.created).toHaveLength(1);
    expect(second.created).toEqual([]);
    expect(second.existing).toEqual(first.created); // 冲突时回的是同一条评审 id
    const count = (await ds.query(`SELECT count(*)::int AS n FROM reviews WHERE project_id=$1`, [projectId]))[0].n;
    expect(count).toBe(1);
    expect(await inboxRows()).toHaveLength(1); // 指派通知不重复
  }, 120_000);

  // —— ② 超时提醒的两个 delayed job ——

  it('建评审时投递两个 delayed job：jobId 带阶段、delay = timeout / timeout+escalate', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(206, ['driver/a.c']);
    await setProject({ timeoutHours: 24, escalateHours: 12 });

    const id = (await processor().runBatch(projectId, [206], 'b-t13-5a')).created[0];

    // bullmq 的自定义 jobId 只接受**恰好 3 段**冒号；两个阶段各一个 ⇒ 终态时能定点移除两个
    const remind = await timeoutQueue.getJob(reviewTimeoutJobId(id, 'remind'));
    const escalate = await timeoutQueue.getJob(reviewTimeoutJobId(id, 'escalate'));
    expect(remind).toBeDefined();
    expect(escalate).toBeDefined();
    expect(remind!.data).toMatchObject({ reviewId: id, escalate: false });
    expect(escalate!.data).toMatchObject({ reviewId: id, escalate: true });
    expect(remind!.opts.delay).toBe(24 * 3600e3);
    expect(escalate!.opts.delay).toBe((24 + 12) * 3600e3);
    // 两个 jobId 互不相同（否则第二个会把第一个顶掉，终态只剩一个可移除）
    expect(reviewTimeoutJobId(id, 'remind')).not.toBe(reviewTimeoutJobId(id, 'escalate'));
  }, 120_000);

  it('未配置时限（timeout/escalate 均为 NULL）→ 用平台默认时限，两级 delayed 链恒定存在', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(207, ['driver/a.c']);
    await setProject({ timeoutHours: null, escalateHours: null });

    const id = (await processor().runBatch(projectId, [207], 'b-t13-5b')).created[0];

    const remind = await timeoutQueue.getJob(reviewTimeoutJobId(id, 'remind'));
    const escalate = await timeoutQueue.getJob(reviewTimeoutJobId(id, 'escalate'));
    expect(remind!.opts.delay).toBe(REVIEW_DEFAULT_TIMEOUT_HOURS * 3600e3);
    // 未配升级时限 → 升级点 = 提醒点再过一个时限（默认 24h ⇒ 48h）：不把升级降级成「和提醒同时炸」
    expect(escalate!.opts.delay).toBe(2 * REVIEW_DEFAULT_TIMEOUT_HOURS * 3600e3);
  }, 120_000);

  // —— ③ 超时提醒本体 ——

  it('超时提醒不改状态：remind → 评审人收到提醒；escalate → admin 收到升级提醒（最多一次）', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(208, ['driver/a.c']);
    const timeout = new TimeoutProcessor({ ds, notify });
    const id = (await processor().runBatch(projectId, [208], 'b-t13-6')).created[0];
    await resetInbox();

    await timeout.run(id, false);

    let inbox = await inboxRows();
    expect(inbox.map((i) => [i.user_id, i.level])).toEqual([[ra, 'info']]);
    expect(inbox[0].body).toContain('r208');
    expect(inbox[0].link).toBe(`/reviews/${id}`);
    // 超时提醒**不自动改状态**（design §7）：评审还在等人处理
    expect((await reviewRow(208))!.status).toBe('pending');

    await timeout.run(id, true);
    inbox = await inboxRows();
    expect(inbox.filter((i) => i.user_id === admin).map((i) => i.level)).toEqual(['alert']);
    expect(inbox.filter((i) => i.user_id === admin)[0].title).toContain('升级');

    // 最多一次：重复触发升级不再刷 admin 的收件箱
    await timeout.run(id, true);
    expect((await inboxRows()).filter((i) => i.user_id === admin)).toHaveLength(1);
    expect((await auditRows()).filter((a) => a.detail.reason === 'timeout-escalated')).toHaveLength(1);
  }, 120_000);

  it('评审已终态 → TimeoutProcessor.run 不产生任何通知（remind 与 escalate 都静默）', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(209, ['driver/a.c']);
    const timeout = new TimeoutProcessor({ ds, notify });
    const id = (await processor().runBatch(projectId, [209], 'b-t13-7')).created[0];
    await ds.query(`UPDATE reviews SET status='approved', decided_at=now(), decided_by=$2 WHERE id=$1`, [id, ra]);
    await resetInbox();

    await timeout.run(id, false);
    await timeout.run(id, true);

    expect(await inboxRows()).toHaveLength(0);
    expect((await auditRows()).filter((a) => String(a.detail.reason ?? '').startsWith('timeout-'))).toHaveLength(0);
  }, 120_000);

  it('评审/项目已不存在 → 静默返回，不抛错（延迟任务在行被删后仍会按时炸出来）', async () => {
    const timeout = new TimeoutProcessor({ ds, notify });

    await expect(timeout.run(999_999_999, false)).resolves.toBeUndefined();
    await expect(timeout.run(999_999_999, true)).resolves.toBeUndefined();
    expect(await inboxRows()).toHaveLength(0);
  }, 120_000);

  it('remind 只催未表态者（D6）：两人评审一人已表态 → 提醒只发未表态者', async () => {
    await addRoute('driver/**', [ra, rb], 10);
    await addCommit(216, ['driver/a.c']);
    const timeout = new TimeoutProcessor({ ds, notify });
    const id = (await processor().runBatch(projectId, [216], 'b-t13-mrc')).created[0];
    expect((await reviewRow(216))!.assignee_ids).toEqual([ra, rb]);
    await ds.query(`INSERT INTO review_verdicts (review_id, user_id, verdict) VALUES ($1,$2,'approved')`, [id, ra]);
    await resetInbox();
    await timeout.run(id, false);
    expect((await inboxRows()).map((i) => i.user_id)).toEqual([rb]);
    await timeout.run(id, true);
    expect((await inboxRows()).filter((i) => i.user_id === admin).map((i) => i.level)).toEqual(['alert']);
  }, 120_000);

  // —— ④ 结果回流在 worker 侧的一半：direct job → 只推给提交人 ——

  it('结果回流经 notify 队列：direct job 只推给提交人，订阅者不参与广播', async () => {
    // rb 订阅整个项目：direct 分支若误走订阅广播，rb 会收到（这正是要防的）
    await ds.query(`DELETE FROM subscriptions WHERE project_id=$1`, [projectId]);
    await ds.query(`INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,'')`, [rb, projectId]);
    await addCommit(210, ['driver/a.c']);

    const data: NotifyJobData = {
      projectId,
      revisions: [210],
      batchId: 'review-done:1',
      direct: {
        userIds: [author],
        title: '评审通过：评审主项目 r210',
        body: '项目「评审主项目」的提交 r210 的评审已通过。',
        link: '/reviews/1',
        level: 'info',
      },
    };

    await dispatchNotifyJob(notify, { data });

    const inbox = await inboxRows();
    expect(inbox.map((i) => i.user_id)).toEqual([author]);
    expect(inbox[0]).toMatchObject({ link: '/reviews/1', level: 'info' });
    expect(inbox[0].body).toContain('r210');
    await ds.query(`DELETE FROM subscriptions WHERE project_id=$1`, [projectId]);
  }, 120_000);

  // —— ⑤ AI 初审入队接线（T19 注入 aiQueue；本任务允许为 null，但入队路径必须有真实断言） ——

  it('aiQueue 存在且 ai_review_enabled=true → 真的入队 ai-review（否则 T19 把队列接上也没人知道）', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(211, ['driver/a.c']);
    // 假队列：只记调用。类型显式写出实参，才能断言「入队名/载荷/opts」三项
    const add = vi.fn(async (_name: string, _data: unknown, _opts?: unknown) => ({ id: 'fake-ai-job' }));
    const aiQueue = { add } as unknown as Queue<AiReviewJobData>;

    const id = (await processor(aiQueue).runBatch(projectId, [211], 'b-t13-ai')).created[0];

    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0]).toBe(AI_REVIEW_JOB_NAME);
    expect(add.mock.calls[0][1]).toEqual({ reviewId: id });
    // 不得设自定义 jobId：`aiReviewJobId` 是 2 段冒号，bullmq 会抛 `Custom Id cannot contain :`
    expect((add.mock.calls[0][2] as { jobId?: string } | undefined)?.jobId).toBeUndefined();
  }, 120_000);

  it('ai_review_enabled=false → 不入队 AI 初审，评审本身照建', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(212, ['driver/a.c']);
    await setProject({ aiEnabled: false });
    const add = vi.fn(async () => ({}));
    const aiQueue = { add } as unknown as Queue<AiReviewJobData>;

    const r = await processor(aiQueue).runBatch(projectId, [212], 'b-t13-ai-2');

    expect(r.created).toHaveLength(1);
    expect(add).not.toHaveBeenCalled();
    // AI 未开 ⇒ ai_state 落 'unavailable'，与人类评审状态互不相干
    expect((await reviewRow(212))!.ai_state).toBe('unavailable');
  }, 120_000);

  it('aiQueue 为 null（T19 之前的装配形态）→ 不抛错，评审与指派通知照常', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(213, ['driver/a.c']);

    const r = await processor(null).runBatch(projectId, [213], 'b-t13-ai-3');

    expect(r.created).toHaveLength(1);
    expect(await inboxRows()).toHaveLength(1);
  }, 120_000);

  // —— ⑥ 副作用失败后的重试补偿（审查 I1） ——
  //
  // 生产端 `QUEUE_REVIEW` 设了 attempts:3 ⇒ 瞬时故障会重试整个 job，但三层副作用
  // （排超时 / 指派通知 / AI 入队）**不是事务性的**：先成功一半、再抛错，重试时评审已存在
  // ⇒ `ON CONFLICT DO NOTHING` 不 RETURNING ⇒ 旧实现直接 `continue`，副作用被永久跳过
  // ⇒ 评审人**永远收不到指派通知**、评审**永远没有超时提醒**（静默失效）。
  // 本组用例钉住「重试必须补齐」，而不只是「重试不炸」。
  it('指派通知首次抛错 → retry 后补齐指派通知与两个 delayed job（不留静默失效）', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(214, ['driver/a.c']);

    // 假 notify：第一次 notifyUsers 抛错（模拟渠道重试耗尽），之后放行——严格复刻
    // 「notifyUsers → deliver 的渠道重试耗尽后 throw」这一条真实失败面
    const real = notify.notifyUsers.bind(notify);
    const notifySpy = vi
      .spyOn(notify, 'notifyUsers')
      .mockRejectedValueOnce(new Error('渠道重试耗尽'))
      .mockImplementation(real as never);
    const p = (): ReviewProcessor =>
      new ReviewProcessor({ ds, notify, timeoutQueue: timeoutQueue as never, aiQueue: null });

    // 首次：评审已建成，但排超时之后的指派通知抛错 ⇒ 该 job 在生产里会重试
    await expect(p().runBatch(projectId, [214], 'b-t13-i1a')).rejects.toThrow('渠道重试耗尽');

    const row = await reviewRow(214);
    const id = row!.id as number;
    expect(row!.status).toBe('pending');
    expect(await inboxRows()).toHaveLength(0); // 通知确实没发出去
    // 首次抛错发生在排超时**之后** ⇒ 两个 delayed job 此刻已在队列里，
    // 「有没有排过」不能作为补偿判据（这正是不能只靠 jobId 存在性判断的原因）
    expect(await timeoutQueue.getJob(reviewTimeoutJobId(id, 'remind'))).toBeDefined();

    // 重试：同一个 revision 再来一次 —— 评审已存在，但副作用必须补齐
    const retry = await p().runBatch(projectId, [214], 'b-t13-i1a');
    notifySpy.mockRestore();

    expect(retry.created).toEqual([]);
    expect(retry.existing).toEqual([id]);
    // ① 指派通知补发（严格一次，不因重试重复骚扰）
    const inbox = await inboxRows();
    expect(inbox.map((i) => i.user_id)).toEqual([ra]);
    expect(inbox[0]).toMatchObject({ level: 'info', link: `/reviews/${id}` });
    expect(inbox[0].body).toContain('r214');
    // ② 两个 delayed job 都在（remind + escalate），delay 与首次建评审时同一口径
    const remind = await timeoutQueue.getJob(reviewTimeoutJobId(id, 'remind'));
    const escalate = await timeoutQueue.getJob(reviewTimeoutJobId(id, 'escalate'));
    expect(remind).toBeDefined();
    expect(escalate).toBeDefined();
    expect(remind!.data).toMatchObject({ reviewId: id, escalate: false });
    expect(escalate!.data).toMatchObject({ reviewId: id, escalate: true });
    expect(remind!.opts.delay).toBe(24 * 3600e3);
    expect(escalate!.opts.delay).toBe((24 + 24) * 3600e3);
    // ③ 只有一条评审（补偿不得变成第二条）
    expect((await ds.query(`SELECT count(*)::int AS n FROM reviews WHERE project_id=$1`, [projectId]))[0].n).toBe(1);

    // 再跑一次（已补齐）→ 整齐：不重复补发通知、不重复排 job
    const again = await p().runBatch(projectId, [214], 'b-t13-i1c');
    expect(again.existing).toEqual([id]);
    expect(await inboxRows()).toHaveLength(1);
  }, 120_000);

  it('重试补齐时重新读取当前指派人与项目开关（不用过期的建评审时快照，也不给终态评审补通知）', async () => {
    await addRoute('driver/**', [ra], 10);
    await addCommit(215, ['driver/a.c']);
    const p = (): ReviewProcessor =>
      new ReviewProcessor({ ds, notify, timeoutQueue: timeoutQueue as never, aiQueue: null });

    // 先「丢」一次：让第一次只建评审、不排任何 job（jobId 全不存在 ⇒ 走补齐分支）
    const deadQueue = { add: vi.fn(async () => { throw new Error('Redis 抖动'); }) } as never;
    await expect(
      new ReviewProcessor({ ds, notify, timeoutQueue: deadQueue, aiQueue: null }).runBatch(projectId, [215], 'b-t13-i1d'),
    ).rejects.toThrow('Redis 抖动');

    const id = (await reviewRow(215))!.id as number;
    expect(await timeoutQueue.getJob(reviewTimeoutJobId(id, 'remind'))).toBeUndefined();

    // 建评审之后、补齐之前，指派被改成 rb：补偿用的是**读取时**的 assignee_ids（rb）
    await ds.query(`UPDATE reviews SET assignee_ids=$2 WHERE id=$1`, [id, [rb]]);
    await resetInbox();

    const retry = await p().runBatch(projectId, [215], 'b-t13-i1d');
    expect(retry.existing).toEqual([id]);
    expect((await inboxRows()).map((i) => i.user_id)).toEqual([rb]);

    // 已终态的评审：补偿分支只补 delayed job，**不补通知**（结果通知已由状态机发过，
    // 再发一条指派通知就是事后骚扰）
    await ds.query(`UPDATE reviews SET status='approved', decided_at=now(), decided_by=$2, assignee_ids=$3 WHERE id=$1`,
      [id, rb, [ra]]);
    const remindId = reviewTimeoutJobId(id, 'remind');
    await timeoutQueue.remove(remindId).catch(() => undefined);
    await timeoutQueue.remove(reviewTimeoutJobId(id, 'escalate')).catch(() => undefined);
    await resetInbox();

    const third = await p().runBatch(projectId, [215], 'b-t13-i1e');
    expect(third.existing).toEqual([id]);
    expect(await inboxRows()).toHaveLength(0);
    expect(await timeoutQueue.getJob(remindId)).toBeDefined();
  }, 120_000);
});
