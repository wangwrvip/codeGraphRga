import 'reflect-metadata';
import { execSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { createDataSource } from '@kb/db';
import {
  HOOK_WAKE_KEY_PREFIX,
  QUEUE_IMPACT,
  QUEUE_WATCH,
  impactJobId,
  loadPlatformConfig,
  projectWorkdir,
  syncJobId,
  watchNowJobId,
} from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { CliCodegraphClient } from '@kb/codegraph-client';
import { SvnSyncProcessor } from '../src/sync/svn-sync.processor';
import { WatchProcessor, dispatchWatchJob } from '../src/watch/watch.processor';
import { WatchWorkerService } from '../src/watch/watch-worker.service';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

process.env.KB_PG_DB ||= 'kb_test';
const root = execSync('git rev-parse --show-toplevel').toString().trim();

/**
 * watch 链路集成：真实 PG(kb_test) + 真实 Redis(db15，与其它集成用例隔离) + 真实 svnadmin 临时仓库。
 *
 * 交付物全部通过依赖注入装配（与 WatchWorkerService 生产装配同构），因此这里不启动 Nest：
 * - WatchProcessor 直接持有真实 DataSource/SvnClient/SvnSyncProcessor；
 * - watch 队列上挂一个真实 Worker，走 dispatchWatchJob，以覆盖「唤醒键 → job → 游标追平」的真实闭环；
 * - 终态告警不走 worker.on('failed')（那需要真跑一条失败 job），而是直接调 handleJobFailed——
 *   它正是 on('failed') 的处理体本体，落库行为完全一致。
 */
d('watch 链路（集成：真实 PG + Redis + svnadmin 临时仓库）', () => {
  let ds: DataSource;
  let redis: Redis;
  let watchQueue: Queue;
  let impactQueue: Queue;
  let worker: Worker;
  let processor: WatchProcessor;
  let tmpRepo: string;
  let trunkUrl: string;
  let productsRoot: string;
  let syncProc: SvnSyncProcessor;
  let productRow: { id: number };
  let projectRow: { id: number };
  let badRow: { id: number };
  let adminRow: { id: number };
  let conn: { host: string; port: number; db: number };

  const wakeKey = (pid: number) => `${HOOK_WAKE_KEY_PREFIX}${pid}`;
  const project = async (pid: number) => (await ds.query(`SELECT * FROM projects WHERE id=$1`, [pid]))[0];
  const commitRevs = async (pid: number) =>
    (await ds.query(`SELECT revision FROM commits WHERE project_id=$1 ORDER BY revision`, [pid])).map((r: { revision: number }) => r.revision);
  const impactJobs = async () => {
    const jobs = await impactQueue.getJobs(['waiting', 'active', 'delayed', 'completed', 'failed']);
    return jobs.map((j) => ({ id: String(j.id), data: j.data as { revisions: number[]; batchId: string } }));
  };
  /** 轮询等待条件成立（真实 job 在别的事件循环里跑，不等就断言会随机失败） */
  const until = async (cond: () => Promise<boolean>, ms = 120_000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await cond()) return true;
      await new Promise((r) => setTimeout(r, 500));
    }
    return false;
  };

  /** 向临时仓库提交一笔（rev 号由仓库自增，调用方按需断言） */
  const commitFile = async (name: string, body: string) => {
    const seed = join(tmpRepo, 'seed', 'src');
    await mkdir(seed, { recursive: true });
    await writeFile(join(seed, name), `${body}\n`);
    execSync(`svn import -m "${name}" "${join(seed, name)}" "file://${join(tmpRepo, 'repo')}/trunk/src/${name}"`, { stdio: 'ignore' });
  };

  beforeAll(async () => {
    // ① 临时 svn 仓库（file:// 协议）：rev1、rev2 作为基线
    tmpRepo = await mkdtemp(join(tmpdir(), 'kb-it-watch-'));
    execSync(`svnadmin create "${join(tmpRepo, 'repo')}"`);
    await mkdir(join(tmpRepo, 'seed', 'src'), { recursive: true });
    await writeFile(join(tmpRepo, 'seed', 'src', 'main.c'), 'int main(void){return 0;}\n');
    execSync(`svn import -m "init" "${tmpRepo}/seed" "file://${join(tmpRepo, 'repo')}/trunk"`, { stdio: 'ignore' });
    await commitFile('util.c', 'int util(void){return 1;}');
    trunkUrl = `file://${join(tmpRepo, 'repo')}/trunk`;

    // ② 工作副本根：一律落在 tmpdir，绝不写仓库里的 products/
    productsRoot = await mkdtemp(join(tmpdir(), 'kb-it-watch-products-'));
    process.env.KB_PRODUCTS_ROOT = productsRoot;

    // ③ 测试库与夹具
    const cfg = loadPlatformConfig(root);
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-watch-p','提交监听集成产品') ON CONFLICT (slug) DO NOTHING`);
    productRow = (await ds.query(`SELECT id FROM products WHERE slug='it-watch-p'`))[0];
    await ds.query(`DELETE FROM projects WHERE slug LIKE 'it-watch-%'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status) VALUES ($1,'it-watch-main','监听主项目',$2,'creating')`,
      [productRow.id, trunkUrl],
    );
    projectRow = (await ds.query(`SELECT id FROM projects WHERE slug='it-watch-main'`))[0];
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status) VALUES ($1,'it-watch-bad','坏项目','file://${tmpRepo}/nope','creating')`,
      [productRow.id],
    );
    badRow = (await ds.query(`SELECT id FROM projects WHERE slug='it-watch-bad'`))[0];
    // 站内信收件人：本用例自建管理员，避免依赖其它用例留下的用户
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES ('it-watch-admin','x','admin') ON CONFLICT (username) DO UPDATE SET role='admin'`,
    );
    adminRow = (await ds.query(`SELECT id FROM users WHERE username='it-watch-admin'`))[0];

    // ④ 装配（与 WatchWorkerService.onModuleInit 同构，除队列/唤醒键落在 db15：
    //    watch 队列只被本例的 Worker 消费，避免与其它集成用例在同一个 db 上互相抢 job）
    conn = { host: cfg.redis.host, port: cfg.redis.port, db: 15 };
    redis = new Redis(conn.port, conn.host, { db: conn.db, maxRetriesPerRequest: 1, enableOfflineQueue: false });
    redis.on('error', () => undefined); // Redis 抖动不该打挂测试进程
    if (redis.status !== 'ready') {
      // enableOfflineQueue=false（与生产同款配置）下，连接就绪前的命令会直接抛错，故先等就绪
      await new Promise<void>((resolve, reject) => {
        redis.once('ready', () => resolve());
        redis.once('error', (e: Error) => reject(e));
      });
    }
    await redis.flushdb();
    watchQueue = new Queue(QUEUE_WATCH, { connection: conn });
    impactQueue = new Queue(QUEUE_IMPACT, { connection: conn });
    const sync = new SvnSyncProcessor(ds, null, new SvnClient({ timeoutMs: 60_000 }), new CliCodegraphClient(), productsRoot);
    syncProc = sync;
    processor = new WatchProcessor({ ds, svn: new SvnClient(), sync, queue: impactQueue, watchQueue, redis, cfg });
    worker = new Worker(QUEUE_WATCH, (job) => dispatchWatchJob(processor, job), { connection: conn, concurrency: 1 });
    await worker.waitUntilReady();
  }, 180_000);

  afterAll(async () => {
    await worker?.close().catch(() => undefined);
    await watchQueue?.close().catch(() => undefined);
    await impactQueue?.close().catch(() => undefined);
    await redis?.flushdb().catch(() => undefined);
    await redis?.quit().catch(() => undefined);
    if (ds) {
      // notifications.project_id 是 ON DELETE SET NULL：删项目不会带走站内信，必须显式清
      await ds.query(`DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE username='it-watch-admin')`).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username='it-watch-admin'`).catch(() => undefined);
      await ds.query(`DELETE FROM sync_events WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-watch-%')`).catch(() => undefined);
      await ds.query(`DELETE FROM commits WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-watch-%')`).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug LIKE 'it-watch-%'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
    if (tmpRepo) await rm(tmpRepo, { recursive: true, force: true });
    if (productsRoot) await rm(productsRoot, { recursive: true, force: true });
  });

  it('契约（真实 bullmq）：自定义 jobId 只接受 3 段式——所以唤醒 job 不能用 watchNowJobId', async () => {
    // bullmq 5.x 的兼容口径：jobId 含 ':' 时冒号分段数必须正好是 3（老 repeatable 的 id 形状）。
    // 后果：shared 里的 watchNowJobId/watchJobId（2 段）与 aiReviewJobId/reviewTimeoutJobId 都不能当 jobId 用；
    // impactJobId/notifyJobId/reviewJobId（3 段）可以。这条断言就是「不设 jobId」这个决策的依据。
    await expect(
      watchQueue.add('probe', { projectId: projectRow.id }, { jobId: watchNowJobId(projectRow.id) }),
    ).rejects.toThrow(/Custom Id cannot contain/);

    const probeId = impactJobId(projectRow.id, 'probe');
    await expect(impactQueue.add('probe', { projectId: projectRow.id }, { jobId: probeId })).resolves.toBeTruthy();
    await (await impactQueue.getJob(probeId))?.remove();
  }, 60_000);

  it('首轮：空工作副本 → checkout + 索引 + commits 入库，游标 null→HEAD 且不产生「新提交」批次', async () => {
    const before = await project(projectRow.id);
    expect(before.last_synced_rev).toBeNull();
    expect(before.status).toBe('creating');

    const round = await processor.runProjectWatch(projectRow.id);

    const after = await project(projectRow.id);
    expect(after.status).toBe('ready');
    expect(after.last_synced_rev).toBe(2);
    expect(await commitRevs(projectRow.id)).toEqual([1, 2]);
    // 坑 2：首轮是基线，不得把 (0,2] 整段历史当成新提交
    expect(round).toEqual({ revisions: [], batchId: null });
    expect(await impactJobs()).toHaveLength(0);
    const events = await ds.query(`SELECT kind, status, detail FROM sync_events WHERE project_id=$1 ORDER BY id`, [projectRow.id]);
    expect(events.some((e: { detail?: { op?: string } }) => e.detail?.op === 'checkout')).toBe(true);
    expect(events.some((e: { detail?: { phase?: string } }) => e.detail?.phase === 'baseline')).toBe(true);
  }, 300_000);

  it('第二轮无新提交 → 幂等空转：游标不变、不入队 impact', async () => {
    const round = await processor.runProjectWatch(projectRow.id);

    expect(round).toEqual({ revisions: [], batchId: null });
    expect((await project(projectRow.id)).last_synced_rev).toBe(2);
    expect(await commitRevs(projectRow.id)).toEqual([1, 2]);
    expect(await impactJobs()).toHaveLength(0);
  }, 300_000);

  it('第三轮有新提交 → 游标推进且只把新 revision 交给 impact（旧的不重复）', async () => {
    await commitFile('third.c', 'int third(void){return 2;}');
    const round = await processor.runProjectWatch(projectRow.id);

    expect(round).toEqual({ revisions: [3], batchId: `${projectRow.id}-3` });
    expect((await project(projectRow.id)).last_synced_rev).toBe(3);
    expect(await commitRevs(projectRow.id)).toEqual([1, 2, 3]);
    const jobs = await impactJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].id).toBe(impactJobId(projectRow.id, `${projectRow.id}-3`));
    expect(jobs[0].data).toEqual({ projectId: projectRow.id, revisions: [3], batchId: `${projectRow.id}-3` });
  }, 300_000);

  it('hook 唤醒：写唤醒键 → runWakeScan 入队 watch-now → job 跑完后游标追平且键被删除', async () => {
    await commitFile('fourth.c', 'int fourth(void){return 3;}');
    await redis.set(wakeKey(projectRow.id), '1', 'EX', 3600);

    expect(await processor.runWakeScan()).toBe(1);
    // job 由真实 Worker 消费；轮询等待游标追上 HEAD(=4)
    expect(await until(async () => (await project(projectRow.id)).last_synced_rev === 4)).toBe(true);

    expect(await redis.exists(wakeKey(projectRow.id))).toBe(0);
    expect(await commitRevs(projectRow.id)).toEqual([1, 2, 3, 4]);
    const jobs = await impactJobs();
    expect(jobs.map((j) => j.data.revisions[0]).sort()).toEqual([3, 4]);
  }, 300_000);

  it('hook 与轮询并存：唤醒轮之后再跑普通轮 → 不重复入库、游标不回退、不再入队', async () => {
    const before = await project(projectRow.id);
    const round = await processor.runProjectWatch(projectRow.id);
    const after = await project(projectRow.id);

    expect(round).toEqual({ revisions: [], batchId: null });
    expect(after.last_synced_rev).toBe(before.last_synced_rev);
    expect(await commitRevs(projectRow.id)).toEqual([1, 2, 3, 4]);   // ON CONFLICT 幂等：没有重复行
    expect(await impactJobs()).toHaveLength(2);                        // 唤醒轮的 impact 不因轮询重放
  }, 300_000);

  it('svn 不可达：抛错上抛 → 终态置 error + watch/error 审计 + admin 收到 level=alert 站内信；同事故去重、跨事故（中间成功一轮）再告警', async () => {
    const err = await processor.runProjectWatch(badRow.id).then(
      () => { throw new Error('本应抛错'); },
      (e: Error) => e,
    );
    expect(err.message).toBeTruthy();
    expect((await project(badRow.id)).status).toBe('syncing');   // 同步管道失败后停在 syncing，靠终态化收口

    // on('failed') 的处理体本体：重试耗尽（attempts=1）后落库告警
    const svc = new WatchWorkerService(ds);
    await svc.handleJobFailed(
      { id: 'watch-now-bad', data: { projectId: badRow.id }, opts: { attempts: 1 }, attemptsMade: 1 } as never,
      err,
    );

    const after = await project(badRow.id);
    expect(after.status).toBe('error');
    expect(after.error_msg).toBeTruthy();
    const events = await ds.query(
      `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 AND kind='watch' ORDER BY id DESC LIMIT 1`,
      [badRow.id],
    );
    expect(events[0].status).toBe('error');
    expect(events[0].detail?.phase).toBe('final');

    const notes = await ds.query(
      `SELECT user_id, project_id, title, body, link, level, read_at FROM notifications WHERE project_id=$1`,
      [badRow.id],
    );
    expect(notes.length).toBeGreaterThan(0);
    const mine = notes.filter((n: { user_id: number }) => n.user_id === adminRow.id);
    expect(mine).toHaveLength(1);
    expect(mine[0].level).toBe('alert');
    expect(mine[0].read_at).toBeNull();
    expect(mine[0].link).toBe(`/projects/${badRow.id}`);
    expect(mine[0].title).toContain('坏项目');

    // 同一事故内的第二轮：**必须真跑一轮失败的 watch**（管道会把 status 重置为 syncing），
    // 不能直接再调 handleJobFailed —— 否则 status 还是上一轮终态化写的 'error'，测的就不是生产时序
    const err2 = await processor.runProjectWatch(badRow.id).then(
      () => { throw new Error('本应抛错'); },
      (e: Error) => e,
    );
    expect(err2.message).toBe(err.message);
    expect((await project(badRow.id)).status).toBe('syncing'); // 真的被重置了：旧键（比 status/errorMsg）在此必然失灵
    await svc.handleJobFailed(
      { id: 'watch-now-bad-2', data: { projectId: badRow.id }, opts: { attempts: 1 }, attemptsMade: 1 } as never,
      err2,
    );
    const notes2 = await ds.query(`SELECT user_id FROM notifications WHERE project_id=$1`, [badRow.id]);
    expect(notes2.filter((n: { user_id: number }) => n.user_id === adminRow.id)).toHaveLength(1); // 同一事故 → 去重
    const finals = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='watch' AND status='error'`,
      [badRow.id],
    );
    expect(finals).toHaveLength(2); // 审计每轮都留，只有站内信被去重

    // 一次成功 = 一次事故的结束：先清掉半成品工作副本，改指好仓库跑通一轮（真实管道会写 svn/info{phase:'done'}）
    await rm(projectWorkdir(productsRoot, 'it-watch-p', 'it-watch-bad'), { recursive: true, force: true }).catch(() => undefined);
    await ds.query(`UPDATE projects SET svn_url=$2 WHERE id=$1`, [badRow.id, trunkUrl]);
    const healed = await processor.runProjectWatch(badRow.id);
    expect(healed).toEqual({ revisions: [], batchId: null }); // 该项目首次同步成功 → 只立基线
    expect((await project(badRow.id)).status).toBe('ready');

    // 再用同一个坏 URL 制造**新事故**：文案与第一次逐字相同（SvnError 内嵌 URL，URL 已改回原值）
    await ds.query(`UPDATE projects SET svn_url=$2 WHERE id=$1`, [badRow.id, `file://${tmpRepo}/nope`]);
    const err3 = await processor.runProjectWatch(badRow.id).then(
      () => { throw new Error('本应抛错'); },
      (e: Error) => e,
    );
    expect(err3.message).toBe(err.message);
    await svc.handleJobFailed(
      { id: 'watch-now-bad-3', data: { projectId: badRow.id }, opts: { attempts: 1 }, attemptsMade: 1 } as never,
      err3,
    );
    const notes3 = await ds.query(`SELECT user_id FROM notifications WHERE project_id=$1`, [badRow.id]);
    expect(notes3.filter((n: { user_id: number }) => n.user_id === adminRow.id)).toHaveLength(2); // 新事故 → 必须再告警
  }, 300_000);

  it('N1：绕过 watch 的同步不推进游标 → 到货的 revision 由 watch 下一轮产出批次，而不是被静默吞掉', async () => {
    // 直投 QUEUE_SVN_SYNC 的路径（管理端 sync/import/reindex、历史页自动回源）由裸进程消费，
    // 它一旦推进 last_synced_rev，watch 下一轮就读到 before==after → 整批静默丢弃：
    // 不建影响面、不通知、不建评审，且不留任何审计。这里用**与 SyncWorkerService 逐字相同的调用形状**
    // （process(job, {advanceCursor:false})）复现那条路径。
    const cursorBefore = (await project(projectRow.id)).last_synced_rev as number;
    await commitFile('fifth.c', 'int fifth(void){return 5;}');
    const head = cursorBefore + 1;
    // 审计行号水位：把「队列路径那次同步」自己写的 done 行与随后 watch 轮写的区分开
    const marker = (
      await ds.query(`SELECT COALESCE(max(id),0)::int AS m FROM sync_events WHERE project_id=$1`, [projectRow.id])
    )[0].m as number;

    await syncProc.process(
      { id: syncJobId(projectRow.id), data: { projectId: projectRow.id, mode: 'auto' }, attemptsMade: 1 } as never,
      { advanceCursor: false },
    );
    // 工作副本与 commits 都追平了……
    expect(await commitRevs(projectRow.id)).toContain(head);
    expect((await project(projectRow.id)).status).toBe('ready');
    // ……但游标必须原地不动，否则这一批就没有任何链路会处理它
    expect((await project(projectRow.id)).last_synced_rev).toBe(cursorBefore);
    // 队列路径自己的收尾审计要如实标注「本次没有推进游标」，运维据此能看懂游标为何没动
    const queueDone = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND id>$2 AND kind='svn' AND status='info'
         AND detail->>'phase'='done' ORDER BY id DESC LIMIT 1`,
      [projectRow.id, marker],
    );
    expect(queueDone).toHaveLength(1);
    expect(queueDone[0].detail.cursorAdvanced).toBe(false);

    // watch 下一轮才把 (cursorBefore, head] 交给影响面
    const round = await processor.runProjectWatch(projectRow.id);
    expect(round).toEqual({ revisions: [head], batchId: `${projectRow.id}-${head}` });
    expect(await impactJobs()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: impactJobId(projectRow.id, `${projectRow.id}-${head}`) })]),
    );
    const batch = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='watch' AND status='ok'
         AND detail->>'phase'='batch' AND detail->>'batchId'=$2`,
      [projectRow.id, `${projectRow.id}-${head}`],
    );
    expect(batch).toHaveLength(1);
    // 同一条收尾审计在 watch 轮里必须是 true：游标确实由 watch 推进了
    const watchDone = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND id>$2 AND kind='svn' AND status='info'
         AND detail->>'phase'='done' ORDER BY id DESC LIMIT 1`,
      [projectRow.id, marker],
    );
    expect(watchDone[0].detail.cursorAdvanced).toBe(true);
  }, 300_000);

  it('D1②：卡在 syncing 的项目在租约过期后被接管重跑（否则 watch 路径永久死亡且完全静默）', async () => {
    await ds.query(`UPDATE projects SET status='syncing', updated_at=now() - interval '30 minutes' WHERE id=$1`, [projectRow.id]);

    const round = await processor.runProjectWatch(projectRow.id);

    expect(round).toEqual({ revisions: [], batchId: null }); // 无新提交，但同步管道确实跑过了
    expect((await project(projectRow.id)).status).toBe('ready'); // 被接管 → 终态回写把 status 带回 ready
    const events = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='watch' AND detail->>'phase' IN ('takeover','skip')
        ORDER BY id DESC LIMIT 1`,
      [projectRow.id],
    );
    expect(events[0].detail).toEqual({ phase: 'takeover', skip: 'stale-syncing' });
  }, 300_000);

  it('D1①：启动对账只回收已过租约的 syncing，不动别的实例刚写下的同步标记（多实例安全）', async () => {
    // 用 projectRow 扮演「另一个实例正在同步」（updated_at 刚刚写过），badRow 扮演「上一个进程死在同步中途」（早已过期）。
    // 依据：任何合法的 syncing 都活不过一个租约（管道自己的 lockDuration 与 svn 超时都 ≤ 它），
    // 所以「早于 now-租约」是可证明的死亡判据；而「早于本进程启动时刻」不是 —— 邻居的 updated_at 写在它
    // 自己那轮同步的**开头**，只要它开始得比本进程早，就同样满足「早于本进程启动时刻」，窄窗口一点没关上。
    await ds.query(`UPDATE projects SET status='syncing', updated_at=now() WHERE id=$1`, [projectRow.id]);
    await ds.query(`UPDATE projects SET status='syncing', updated_at=now() - interval '30 minutes' WHERE id=$1`, [badRow.id]);

    const healed = await new WatchWorkerService(ds).reconcileStaleSyncing();

    // 裸 query() 的 UPDATE 回 [rows, rowCount]：读错元素会拿到数组/undefined，故先钉住类型
    expect(typeof healed).toBe('number');
    expect(healed).toBeGreaterThanOrEqual(1);
    expect((await project(projectRow.id)).status).toBe('syncing'); // 邻居的同步标记必须留着
    expect((await project(badRow.id)).status).toBe('ready'); // 遗留者被回收
  }, 60_000);

  it('D2：同 jobId 的 impact job 已 completed 时重放 → 先移除再重投（不然 queue.add 静默 no-op，批次永远不再执行）', async () => {
    // batchId = `${projectId}-${after}` 与内容无关：游标回拨重放会产出同一个 jobId，而 bullmq 对仍在
    // completed 集合里的 jobId 让 add 变成**静默 no-op**（无异常、返回旧 job）—— 现场证据见 T21（dev Redis
    // 的 bull:commit-impact:impact:3:3-4156）。用真 Redis（db15）+ 真 completed job 复现这条链路。
    // ARRANGE：本用例只考「重放」这一件事，先把状态摆正，避免被上一个用例的遗留状态干扰
    await ds.query(`UPDATE projects SET status='ready' WHERE id=$1`, [projectRow.id]);
    const after = (await project(projectRow.id)).last_synced_rev as number;
    const batchId = `${projectRow.id}-${after}`;
    const jobId = impactJobId(projectRow.id, batchId);

    const probe = new Worker(QUEUE_IMPACT, async () => undefined, { connection: conn });
    await probe.waitUntilReady();
    await impactQueue.add('impact', { projectId: projectRow.id, revisions: [after], batchId }, { jobId });
    expect(await until(async () => (await (await impactQueue.getJob(jobId))?.getState()) === 'completed')).toBe(true);
    await probe.close();

    // 重放：游标回拨一格，watch 轮会重新产出**同一个 after**（= 同一个 batchId/jobId）
    await ds.query(`UPDATE projects SET last_synced_rev=$2 WHERE id=$1`, [projectRow.id, after - 1]);
    const round = await processor.runProjectWatch(projectRow.id);

    expect(round).toEqual({ revisions: [after], batchId });
    const replay = await impactQueue.getJob(jobId);
    expect(await replay?.getState()).toBe('waiting'); // 真的重新排队了，而不是被静默吞掉
    const rerun = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='watch' AND detail->>'phase'='impact-rerun'`,
      [projectRow.id],
    );
    expect(rerun).toHaveLength(1);
    expect(rerun[0].detail).toMatchObject({ batchId, state: 'completed' });
  }, 300_000);
});
