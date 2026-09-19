import 'reflect-metadata';
import { mkdir, mkdtemp, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { createDataSource } from '@kb/db';
import {
  QUEUE_NOTIFY,
  createCredentialCipher,
  loadPlatformConfig,
  notifyJobId,
  projectWorkdir,
  reviewJobId,
  type CredentialCipher,
  type NotifyJobData,
  type ReviewJobData,
} from '@kb/shared';
import type { SvnAuth, SvnClient } from '@kb/svn-client';
import type { ImpactRef } from '@kb/codegraph-client';
import { ImpactProcessor, NOTIFY_JOB_NAME, type ImpactDeps2 } from '../src/impact/impact.processor';
import { ImpactWorkerService, dispatchImpactBatch } from '../src/impact/impact-worker.service';
import { SqliteNodeLookup } from '../src/impact/node-lookup';
import { WatchWorkerService } from '../src/watch/watch-worker.service';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

// node:sqlite 在 vite 下被 'sqlite' 包误解析，夹具经 createRequire 加载（同 node-lookup.spec.ts）
const { DatabaseSync } = createRequire(__filename)('node:' + 'sqlite') as {
  DatabaseSync: new (p: string) => { exec(s: string): void; close(): void };
};

const PRODUCT_SLUG = 'it-impact-p';
const PROJECT_SLUG = 'it-impact-main';
/** 真实 FGV100 形态：svn_url 是分支 URL，diff 的 Index 路径相对仓库根 → 必须剥成项目相对路径 */
const SVN_URL = 'https://h/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple';
const INDEX_PREFIX = 'trunk/NVR_APP/branches/projectMixmultiple';

/**
 * impact 任务集成：真实 PG(kb_test) + 真实 Redis(db14，与 watch 用例的 db15 隔离)。
 *
 * 刻意**不跑真实 svn**：SvnClient.diff 用 stub 返回固定 unified diff（省去 svnadmin 临时仓库），
 * codegraph 侧也不 spawn CLI——在 tmpdir 的假 workdir 里用 node:sqlite 建一个与本次 diff 行号
 * 对齐的 `.codegraph/codegraph.db`，callers 同样注入 stub。这样覆盖的是本任务自己的编排与降级逻辑，
 * 而不是 change 2/3 的 svn 管道（那已由 sync/watch 用例覆盖）。
 */
d('impact 任务（集成：真实 PG + Redis + 假 workdir 的 codegraph 索引库）', () => {
  let ds: DataSource;
  let redis: Redis;
  let queue: Queue<NotifyJobData | ReviewJobData>;
  let productsRoot: string;
  let workdir: string;
  let dbPath: string;
  let projectId: number;
  let conn: { host: string; port: number; db: number };
  let cipher: CredentialCipher;
  let adminId: number;
  /** fakeSvn 记录的最近一次 auth：带凭据项目必须收到解密后的 auth，匿名项目必须收到 undefined */
  let authSeen: SvnAuth | undefined;

  /** 假 workdir 里的索引库：整文件节点 + 两个符号（行号与下面的 diff 对齐） */
  const createIndexDb = async (): Promise<void> => {
    await mkdir(join(workdir, '.codegraph'), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE nodes (
      id INTEGER PRIMARY KEY, kind TEXT, name TEXT, qualified_name TEXT, file_path TEXT, language TEXT,
      start_line INTEGER, end_line INTEGER, start_column INTEGER, end_column INTEGER, docstring TEXT,
      signature TEXT, visibility TEXT, is_exported INTEGER, is_async INTEGER, is_static INTEGER,
      is_abstract INTEGER, decorators TEXT, type_parameters TEXT, return_type TEXT, updated_at TEXT);
      INSERT INTO nodes (kind,name,qualified_name,file_path,start_line,end_line) VALUES
        ('file','StorePicMgr.c','libStore/StorePicMgr.c','libStore/StorePicMgr.c',1,846),
        ('function','picStore_DISK','picStore_DISK','libStore/StorePicMgr.c',513,577),
        ('function','picStoreFromFile','picStoreFromFile','libStore/StorePicMgr.c',583,600);`);
    db.close();
  };

  /** Index 路径按仓库根形态写（trunk/…/项目段/…），才能真正验证 toProjectRelativePath 生效 */
  const unifiedDiff = (path: string, hunk: string): string => {
    const idx = `${INDEX_PREFIX}/${path}`;
    return [
      `Index: ${idx}`,
      '='.repeat(67),
      `--- ${idx}\t(revision 1)`,
      `+++ ${idx}\t(revision 2)`,
      hunk,
      ' context line',
      '+added line',
      '',
    ].join('\n');
  };

  const DIFF_OF: Record<number, string> = {
    4: unifiedDiff('libStore/StorePicMgr.c', '@@ -515,3 +515,4 @@'), // 命中 513-577 的函数
   5: unifiedDiff('libStore/StorePicMgr.c', '@@ -800,2 +800,3 @@'), // 落在整文件节点(1-846)内、两个符号外 → 文件级降级
    6: unifiedDiff('src/new.c', '@@ -1,1 +1,1 @@'), // 未索引文件 → 文件级 + symbols:[]
  };

  const fakeSvn = {
    diff: async (_url: string, _from: number, to: number, auth?: SvnAuth): Promise<string> => {
      authSeen = auth;
      const out = DIFF_OF[to];
      if (!out) throw new Error(`用例未预置 r${to} 的 diff`);
      return out;
    },
  } as unknown as SvnClient;

  const fakeCallers = async (): Promise<ImpactRef[]> => [
    { name: 'picStoreFromFile', kind: 'function', path: 'libStore/StorePicMgr.c', line: 583 },
  ];

  const build = (over: Partial<ImpactDeps2> = {}): ImpactProcessor =>
    new ImpactProcessor({
      ds,
      svn: fakeSvn,
      cipher,
      lookupFactory: (dir) => new SqliteNodeLookup(join(dir, '.codegraph', 'codegraph.db')),
      callersFactory: () => fakeCallers,
      queue,
      ...over,
    });

  /** 只数本项目下发给我这个 admin 的站内信（notifications 会广播给全体 admin，必须按 user_id 过滤） */
  const notesFor = async (userId: number): Promise<Array<{ level: string; title: string }>> =>
    ds.query(`SELECT level, title FROM notifications WHERE project_id=$1 AND user_id=$2`, [projectId, userId]);

  /** 轮询等待条件成立（真实 job 在别的事件循环里跑，不等就断言会随机失败） */
  const until = async (cond: () => Promise<boolean>, ms = 20_000): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await cond()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const stateOf = async (jobId: string): Promise<string | undefined> => (await queue.getJob(jobId))?.getState();
  /** 把指定的下游 job 真的跑完（completed）——这才是「重放会被静默吞掉」的生产形态 */
  const completeJobs = async (...jobIds: string[]): Promise<void> => {
    const probe = new Worker(QUEUE_NOTIFY, async () => undefined, { connection: conn });
    await probe.waitUntilReady();
    try {
      expect(await until(async () => (await Promise.all(jobIds.map(stateOf))).every((s) => s === 'completed'))).toBe(true);
    } finally {
      await probe.close();
    }
  };
  /** 某批次下某 phase 的审计行（kind 列 + detail.kind 一起看） */
  const auditsOf = async (phase: string, batchId: string): Promise<Array<{ kind: string; detail: Record<string, unknown> }>> =>
    ds.query(
      `SELECT kind, detail FROM sync_events WHERE project_id=$1 AND detail->>'phase'=$2 AND detail->>'batchId'=$3 ORDER BY id`,
      [projectId, phase, batchId],
    );

  const impactOf = async (revision: number): Promise<{ level: string; reason?: string; files: Array<{ path: string; level: string; symbols: Array<{ name: string; url: string }>; callers: Array<{ name: string }> }> }> =>
    (await ds.query(`SELECT impact FROM commits WHERE project_id=$1 AND revision=$2`, [projectId, revision]))[0].impact;

  beforeAll(async () => {
    // 工作副本根一律落在 tmpdir（products/ 只读铁律）
    productsRoot = await mkdtemp(join(tmpdir(), 'kb-it-impact-products-'));
    process.env.KB_PRODUCTS_ROOT = productsRoot;
    workdir = projectWorkdir(productsRoot, PRODUCT_SLUG, PROJECT_SLUG);
    dbPath = join(workdir, '.codegraph', 'codegraph.db');
    await createIndexDb();

    // 主密钥：带凭据项目的影响面要解密 svn 凭据（与 watch/sync 集成用例同一夹具口径）
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 10).toString('base64');
    const cfg = loadPlatformConfig(process.cwd());
    cipher = createCredentialCipher(cfg.masterKey as string);
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO products (slug, name) VALUES ($1,'影响面集成产品') ON CONFLICT (slug) DO NOTHING`, [PRODUCT_SLUG]);
    await ds.query(`DELETE FROM projects WHERE slug LIKE 'it-impact-%'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status) SELECT id, $1, '影响面主项目', $2, 'ready' FROM products WHERE slug=$3`,
      [PROJECT_SLUG, SVN_URL, PRODUCT_SLUG],
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug=$1`, [PROJECT_SLUG]))[0].id;
    // 站内信收件人：本用例自建管理员，避免依赖其它用例留下的用户
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES ('it-impact-admin','x','admin') ON CONFLICT (username) DO UPDATE SET role='admin'`,
    );
    adminId = (await ds.query(`SELECT id FROM users WHERE username='it-impact-admin'`))[0].id;
    // commits 行按 change 2 管道的产物形态插入：changed_files 有值、impact 为 NULL（本任务只写 impact）
    for (const rev of [4, 5, 6]) {
      await ds.query(
        `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files, impact)
         VALUES ($1,$2,'alice', now(), $3, $4, NULL)
         ON CONFLICT (project_id, revision) DO UPDATE SET impact=NULL`,
        [projectId, rev, `r${rev}`, JSON.stringify(['libStore/StorePicMgr.c'])],
      );
    }

    conn = { host: cfg.redis.host, port: cfg.redis.port, db: 14 };
    redis = new Redis(conn.port, conn.host, { db: conn.db, maxRetriesPerRequest: 1, enableOfflineQueue: false });
    redis.on('error', () => undefined); // Redis 抖动不该打挂测试进程
    if (redis.status !== 'ready') {
      await new Promise<void>((resolve, reject) => {
        redis.once('ready', () => resolve());
        redis.once('error', (e: Error) => reject(e));
      });
    }
    await redis.flushdb();
    queue = new Queue(QUEUE_NOTIFY, { connection: conn });
    await queue.waitUntilReady();
  }, 120_000);

  afterAll(async () => {
    await queue?.close().catch(() => undefined);
    await redis?.flushdb().catch(() => undefined);
    await redis?.quit().catch(() => undefined);
    if (ds) {
      // notifications.project_id 是 ON DELETE SET NULL：删项目不会带走站内信，必须显式清
      await ds.query(`DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE username='it-impact-admin')`).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username='it-impact-admin'`).catch(() => undefined);
      await ds.query(`DELETE FROM sync_events WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-impact-%')`).catch(() => undefined);
      await ds.query(`DELETE FROM commits WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-impact-%')`).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug LIKE 'it-impact-%'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
    if (productsRoot) await rm(productsRoot, { recursive: true, force: true });
  });

  it('行区间命中 → commits.impact 落库 level=symbol，symbols/callers 有内容（路径已剥成项目相对）', async () => {
    const ok = await build().runBatch(projectId, [4], 'b1');

    expect(ok).toBe(1);
    const impact = await impactOf(4);
    expect(impact.level).toBe('symbol');
    expect(impact.reason).toBeUndefined();
    expect(impact.files).toHaveLength(1);
    expect(impact.files[0].path).toBe('libStore/StorePicMgr.c'); // Index 的 trunk/…/项目段/ 前缀已剥掉
    expect(impact.files[0].level).toBe('symbol');
    expect(impact.files[0].symbols[0]).toMatchObject({
      name: 'picStore_DISK',
      path: 'libStore/StorePicMgr.c',
      line: 513,
      kind: 'function',
      url: `/browse/${PRODUCT_SLUG}/${PROJECT_SLUG}/libStore/StorePicMgr.c#L513`,
    });
    expect(impact.files[0].callers[0].name).toBe('picStoreFromFile');
  }, 60_000);

  it('行区间不命中 → 整文件降级 level=file（带回该文件全部符号）', async () => {
    const ok = await build().runBatch(projectId, [5], 'b2');

    expect(ok).toBe(1); // 回执只排除 unavailable：文件级降级仍算「算出来了」
    const impact = await impactOf(5);
    expect(impact.level).toBe('file');
    expect(impact.files[0]).toMatchObject({ path: 'libStore/StorePicMgr.c', level: 'file' });
    expect(impact.files[0].symbols.map((s) => s.name)).toEqual(['picStore_DISK', 'picStoreFromFile']);
    // 文件级降级不取调用方（扇出闸）：整文件最多 200 个符号，逐符号取调用方会滚到数千条
    expect(impact.files[0].callers).toEqual([]);
    expect(impact.files[0].reason).toContain('文件级');
  }, 60_000);

  it('节点库缺失（删掉 .codegraph/codegraph.db）→ level=unavailable + reason，且 commits.impact 仍然写入（不抛错）', async () => {
    await unlink(dbPath);
    try {
      const ok = await build().runBatch(projectId, [6], 'b3');

      expect(ok).toBe(0);
      const impact = await impactOf(6);
      expect(impact.level).toBe('unavailable');
      expect(impact.reason).toBeTruthy();
      expect(impact.files).toEqual([]);
    } finally {
      await createIndexDb(); // 恢复夹具，后续用例仍要读这个库
    }
  }, 60_000);

  it('同一批 3 个 revision → 三次 UPDATE 且互不覆盖', async () => {
    const ok = await build().runBatch(projectId, [4, 5, 6], 'b4');

    expect(ok).toBe(3); // 三个 revision 都不是 unavailable（4=symbol，5/6=file）
    const rows = await ds.query(`SELECT revision, impact FROM commits WHERE project_id=$1 AND revision IN (4,5,6) ORDER BY revision`, [projectId]);
    expect(rows.map((r: { revision: number }) => r.revision)).toEqual([4, 5, 6]);
    expect(rows.map((r: { impact: { level: string } }) => r.impact.level)).toEqual(['symbol', 'file', 'file']);
    expect(rows[0].impact.files[0].symbols[0].name).toBe('picStore_DISK');
    expect(rows[1].impact.files[0].symbols).toHaveLength(2);
  }, 60_000);

  it('runBatch 末尾：入队 1 个 notify job 与 1 个 review job（jobId 分别为 notify:/review: 前缀）', async () => {
    const batchId = 'b5';
    await build().runBatch(projectId, [4], batchId);

    const notify = await queue.getJob(notifyJobId(projectId, batchId));
    const review = await queue.getJob(reviewJobId(projectId, batchId));
    expect(notify).toBeTruthy();
    expect(review).toBeTruthy();
    expect(notify?.data).toEqual({ projectId, revisions: [4], batchId });
    expect(review?.data).toEqual({ projectId, revisions: [4], batchId });
  }, 60_000);

  it('queue.add 抛错时：impact 落库已完成、异常被吞、写审计（不阻塞）', async () => {
    const batchId = 'b6';
    // 入队前会先 getJob 查重放：这里返回 undefined = 没有既有 job，于是走到 add 并在 add 上抛错
    const broken = {
      getJob: async () => undefined,
      add: async () => {
        throw new Error('Redis 抖动：命令超时');
      },
    } as unknown as Queue<NotifyJobData | ReviewJobData>;

    await expect(build({ queue: broken }).runBatch(projectId, [4], batchId)).resolves.toBe(1);

    // impact 已落库（通知失败不影响影响面）
    expect((await impactOf(4)).level).toBe('symbol');
    const events = await ds.query(
      `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 AND status='error' AND detail->>'batchId'=$2 ORDER BY id`,
      [projectId, batchId],
    );
    expect(events.map((e: { kind: string }) => e.kind).sort()).toEqual(['notify', 'review']);
    expect(events[0].detail.message).toContain('Redis 抖动');
  }, 60_000);

  it('D2 下游：同 jobId 的 notify/review 已 completed 时重放 → 两跳各自移除后重投（不然 queue.add 静默 no-op）', async () => {
    // 下游跳到 notify/review 用的 jobId 是 notifyJobId/reviewJobId(projectId, batchId) —— 与 batchId 一样内容无关。
    // 上游（watch→impact）修好之后，影响的只是「impact 会重算」；若下游这一跳不查重放，用户重放后依然收不到
    // 通知、建不出评审，而且原来的实现照样写 notify/ok{phase:'enqueue'} 谎报成功。
    const batchId = 'b9';
    await build().runBatch(projectId, [4], batchId);
    expect(await stateOf(notifyJobId(projectId, batchId))).toBe('waiting');
    await completeJobs(notifyJobId(projectId, batchId), reviewJobId(projectId, batchId));

    await build().runBatch(projectId, [4], batchId); // 重放同一批次

    expect(await stateOf(notifyJobId(projectId, batchId))).toBe('waiting');
    expect(await stateOf(reviewJobId(projectId, batchId))).toBe('waiting');
    const rerun = await auditsOf('downstream-rerun', batchId);
    expect(rerun.map((r) => r.kind)).toEqual(['impact', 'impact']); // 审计行 kind='impact'，不是 notify/review
    expect(rerun.map((r) => r.detail.kind).sort()).toEqual(['notify', 'review']);
    expect(rerun.every((r) => r.detail.state === 'completed')).toBe(true);
  }, 60_000);

  it('D2 下游：job 仍在途（waiting）→ 真幂等去重，不重复投递也不写成功审计', async () => {
    const batchId = 'b10';
    await build().runBatch(projectId, [4], batchId); // 第一次：两跳都真的投出去了
    expect((await auditsOf('enqueue', batchId)).map((r) => r.kind).sort()).toEqual(['notify', 'review']);

    await build().runBatch(projectId, [4], batchId); // 在途时再跑同一批次

    expect(await stateOf(notifyJobId(projectId, batchId))).toBe('waiting');
    expect(await stateOf(reviewJobId(projectId, batchId))).toBe('waiting');
    // 关键：没有第二条 enqueue 成功审计（旧实现无条件写，去重时就是谎报）
    expect((await auditsOf('enqueue', batchId)).map((r) => r.kind).sort()).toEqual(['notify', 'review']);
    const dup = await auditsOf('downstream-duplicate', batchId);
    expect(dup.map((r) => r.detail.kind).sort()).toEqual(['notify', 'review']);
    expect(dup.every((r) => r.detail.state === 'waiting')).toBe(true);
  }, 60_000);

  it('D2 下游：两跳各自独立判定——notify 已 completed 走重放，review 从未建过走首次投递，互不影响', async () => {
    // 现实形态：上一轮跑到「notify 已投、review 还没投」之间就死了，重放时两条 job 的历史状态并不一样
    const batchId = 'b11';
    const notifyId = notifyJobId(projectId, batchId);
    await queue.add(NOTIFY_JOB_NAME, { projectId, revisions: [4], batchId }, { jobId: notifyId });
    await completeJobs(notifyId); // review 此时根本不存在，故只等 notify

    await build().runBatch(projectId, [4], batchId);

    const rerun = await auditsOf('downstream-rerun', batchId);
    expect(rerun).toHaveLength(1);
    expect(rerun[0].detail.kind).toBe('notify'); // 只有 notify 走了重放分支，review 不受牵连
    expect(await stateOf(notifyId)).toBe('waiting');
    expect(await stateOf(reviewJobId(projectId, batchId))).toBe('waiting');
    expect((await auditsOf('downstream-duplicate', batchId))).toEqual([]);
  }, 60_000);

  it('D2 下游：BullMQ 自动重试（attemptsMade>0）时下游已 completed → 不重投，用户不会收到第二条通知', async () => {
    // 触发链：`UPDATE commits.impact` 抛错 → finally 里已把 notify/review 投出去且已被消费成 completed
    // → 5s backoff 后 BullMQ 自动重试 → 若按「completed 就 remove 后重投」，用户会收到**第二条同批通知**。
    // completed 是唯一代表「用户已经收到了」的状态，自动重试时重投它就是这个 change 反复防的轰炸失败模式。
    const batchId = 'b12';
    const notifyId = notifyJobId(projectId, batchId);
    const delivered: string[] = [];
    // 常驻探针 = 下游消费者：它每消费一次，等价于「用户收到一次通知」
    const probe = new Worker(QUEUE_NOTIFY, async (job) => {
      delivered.push(String(job.id));
    }, { connection: conn });
    await probe.waitUntilReady();
    try {
      await dispatchImpactBatch(build(), { data: { projectId, revisions: [4], batchId }, attemptsMade: 0 });
      expect(await until(async () => (await stateOf(notifyId)) === 'completed')).toBe(true);
      expect(delivered.filter((id) => id === notifyId)).toHaveLength(1);

      // 同一个 job 的第二次执行（BullMQ 自动重试）
      await dispatchImpactBatch(build(), { data: { projectId, revisions: [4], batchId }, attemptsMade: 1 });
      await new Promise((r) => setTimeout(r, 1_000)); // 若被重投，探针会在这段时间内消费掉

      expect(delivered.filter((id) => id === notifyId)).toHaveLength(1); // 用户只收到一次
      expect(await stateOf(notifyId)).toBe('completed'); // 没有被 remove + 重投
      const dup = await auditsOf('downstream-duplicate', batchId);
      expect(dup.map((r) => r.detail.kind).sort()).toEqual(['notify', 'review']);
      expect(dup.every((r) => r.detail.state === 'completed' && r.detail.attempt === 1)).toBe(true);
    } finally {
      await probe.close();
    }
  }, 60_000);

  it('D2 下游：自动重试时下游是 failed（从没投成功过）→ 仍然重投，不把「没送达」当「已送达」', async () => {
    const batchId = 'b13';
    const notifyId = notifyJobId(projectId, batchId);
    await queue.add(NOTIFY_JOB_NAME, { projectId, revisions: [4], batchId }, { jobId: notifyId, attempts: 1 });
    const probe = new Worker(QUEUE_NOTIFY, async () => {
      throw new Error('渠道不可达');
    }, { connection: conn });
    await probe.waitUntilReady();
    expect(await until(async () => (await stateOf(notifyId)) === 'failed')).toBe(true);
    await probe.close();

    await dispatchImpactBatch(build(), { data: { projectId, revisions: [4], batchId }, attemptsMade: 1 });

    expect(await stateOf(notifyId)).toBe('waiting'); // failed ≠ 已送达 → 重投救回
    const rerun = await auditsOf('downstream-rerun', batchId);
    expect(rerun.map((r) => r.detail.kind)).toEqual(['notify']);
  }, 60_000);

  it('带凭据项目：svn diff 必须带上解密后的 auth（匿名调用在带凭据项目上会被 svn 直接拒掉）', async () => {
    // 匿名项目：auth 必须是 undefined（不要凭空造凭据）
    await build().runBatch(projectId, [4], 'b7a');
    expect(authSeen).toBeUndefined();

    // 带凭据项目：密文三元组按 api 侧口径写入，掩码列只存掩码
    const triple = cipher.encrypt(JSON.stringify({ username: 'impact-user', password: 'pw-1' }));
    await ds.query(
      `UPDATE projects SET cred_enc=$2, cred_iv=$3, cred_tag=$4, cred_username_masked=$5 WHERE id=$1`,
      [projectId, triple.enc, triple.iv, triple.tag, 'imp***'],
    );
    try {
      await build().runBatch(projectId, [4], 'b7b');

      expect(authSeen).toMatchObject({ username: 'impact-user', password: 'pw-1' });
      // 解密审计只留掩码，不落明文密码
      const credRows = await ds.query(
        `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='cred' ORDER BY id DESC LIMIT 1`,
        [projectId],
      );
      expect(credRows[0].detail).toMatchObject({ op: 'decrypt', usernameMasked: 'imp***', hasCert: false });
      expect(JSON.stringify(credRows[0].detail)).not.toContain('pw-1');
    } finally {
      await ds.query(
        `UPDATE projects SET cred_enc=NULL, cred_iv=NULL, cred_tag=NULL, cred_username_masked=NULL WHERE id=$1`,
        [projectId],
      );
    }
  }, 60_000);

  it('跨任务：impact 的终态审计不得顶掉 watch 的告警幂等闸（同事故同文案仍只发 1 条站内信）', async () => {
    const err = new Error('数据库不可用：连接被拒绝');
    const watch = new WatchWorkerService(ds);
    const impact = new ImpactWorkerService(ds);
    const watchJob = { id: 'watch-final', data: { projectId }, opts: { attempts: 1 }, attemptsMade: 1 } as never;

    // ① 一次 watch 终态失败 → 1 条站内信 + 一条 phase='final' 的 watch/error 审计
    await watch.handleJobFailed(watchJob, err);
    expect(await notesFor(adminId)).toHaveLength(1);

    // ② impact 终态失败：同 kind='watch' + status='error' 的审计（detail.phase='impact-final'）
    await impact.handleJobFailed(
      { id: 'impact-final', data: { projectId, batchId: 'b8' }, opts: { attempts: 1 }, attemptsMade: 1 } as never,
      new Error('影响面批次失败：索引库缺失'),
    );

    // ③ 同一事故再来一轮同文案 watch 终态失败 → 幂等闸必须仍然命中（旧实现会因最近一条 watch/error
    //    变成 impact 那条而误判成「新事故」，给全体 admin 重复发告警）
    await watch.handleJobFailed(watchJob, err);
    expect(await notesFor(adminId)).toHaveLength(1);
  }, 60_000);
});
