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
  QUEUE_SVN_SYNC,
  createCredentialCipher,
  loadPlatformConfig,
  projectWorkdir,
  syncJobId,
} from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { CliCodegraphClient } from '@kb/codegraph-client';
import { SvnSyncProcessor } from '../src/sync/svn-sync.processor';
import { runFileLastCommitBackfill } from '../src/sync/file-last-commit-backfill';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

process.env.KB_PG_DB ||= 'kb_test';
const root = execSync('git rev-parse --show-toplevel').toString().trim();

d('同步管道全链路（集成：真实 PG + Redis + svnadmin 临时仓库）', () => {
  let ds: DataSource;
  let tmpRepo: string;
  let trunkUrl: string;
  let productRow: { id: number };
  let projectRow: { id: number };

  beforeAll(async () => {
    // ① 临时 svn 仓库（file:// 协议，无需 svnserve）
    tmpRepo = await mkdtemp(join(tmpdir(), 'kb-it-svn-'));
    const repoDir = join(tmpRepo, 'repo');
    execSync(`svnadmin create "${repoDir}"`);
    const seedDir = join(tmpRepo, 'seed');
    await mkdir(join(seedDir, 'src'), { recursive: true });
    await writeFile(join(seedDir, 'src', 'main.c'), 'int main(void){return 0;}\n');
    execSync(`svn import -m "init" "${seedDir}" "file://${repoDir}/trunk"`, { stdio: 'ignore' });
    // 第二笔提交，供增量 update 断言
    await writeFile(join(seedDir, 'src', 'util.c'), 'int util(void){return 1;}\n');
    execSync(`svn import -m "add util" "${seedDir}/src/util.c" "file://${repoDir}/trunk/src/util.c"`, { stdio: 'ignore' });
    trunkUrl = `file://${repoDir}/trunk`;

    // ② 测试库
    const cfg = loadPlatformConfig(root);
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    // ③ fixture：产品 + 匿名/带凭据两个项目
    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-products', '集成测试产品') ON CONFLICT (slug) DO NOTHING`);
    productRow = (await ds.query(`SELECT id FROM products WHERE slug='it-products'`))[0];
    await ds.query(`DELETE FROM projects WHERE slug LIKE 'it-%'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status) VALUES ($1,'it-anon','匿名项目',$2,'creating')`,
      [productRow.id, trunkUrl],
    );
    projectRow = (await ds.query(`SELECT id FROM projects WHERE slug='it-anon'`))[0];

    const cipher = createCredentialCipher(Buffer.alloc(32, 3).toString('base64'));
    const triple = cipher.encrypt(JSON.stringify({ username: 'ituser', password: 'itpass' }));
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, cred_enc, cred_iv, cred_tag, cred_username_masked, status)
       VALUES ($1,'it-cred','凭据项目',$2,$3,$4,$5,'i***','creating')`,
      [productRow.id, trunkUrl, triple.enc, triple.iv, triple.tag],
    );
  }, 120_000);

  afterAll(async () => {
    if (ds) {
      await ds.query(`DELETE FROM sync_events WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-%')`).catch(() => undefined);
      await ds.query(`DELETE FROM commits WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-%')`).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug LIKE 'it-%'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
    if (tmpRepo) await rm(tmpRepo, { recursive: true, force: true });
    // 清理 products 下的测试工作副本与索引
    await rm(projectWorkdir(join(root, 'products'), 'it-products', 'it-anon'), { recursive: true, force: true }).catch(() => undefined);
    await rm(join(root, 'products', 'it-products'), { recursive: true, force: true }).catch(() => undefined);
  });

  const processorWith = (cipherKey?: Buffer) => {
    const cipher = cipherKey ? createCredentialCipher(cipherKey.toString('base64')) : null;
    return new SvnSyncProcessor(ds, cipher, new SvnClient({ timeoutMs: 60_000 }), new CliCodegraphClient(), join(root, 'products'));
  };

  it('全链路：checkout→索引→commits→状态 ready→sync_events 审计', async () => {
    await processorWith().process({ id: 'manual', data: { projectId: projectRow.id }, attemptsMade: 1 } as never);

    const proj = (await ds.query(`SELECT * FROM projects WHERE slug='it-anon'`))[0];
    expect(proj.status).toBe('ready');
    expect(proj.last_synced_rev).toBe(2);            // 临时仓库共 2 笔提交
    const workdir = projectWorkdir(join(root, 'products'), 'it-products', 'it-anon');
    expect(workdir).toContain('products/it-products/it-anon');

    const commits = await ds.query(`SELECT revision FROM commits WHERE project_id=$1 ORDER BY revision`, [projectRow.id]);
    expect(commits.map((c: { revision: number }) => c.revision)).toEqual([1, 2]);

    const events = await ds.query(`SELECT kind, status, detail FROM sync_events WHERE project_id=$1 ORDER BY id`, [projectRow.id]);
    expect(events.some((e: { kind: string; status: string }) => e.kind === 'svn' && e.status === 'ok')).toBe(true);
    expect(events.some((e: { detail: { op?: string } }) => e.detail?.op === 'checkout')).toBe(true);
  }, 300_000);

  it('增量 update：新建提交后再跑管道 → last_synced_rev 推进、无重复 commit 行', async () => {
    const seedDir = join(tmpRepo, 'seed');
    await writeFile(join(seedDir, 'src', 'third.c'), 'int third(void){return 2;}\n');
    execSync(`svn import -m "third" "${seedDir}/src/third.c" "file://${join(tmpRepo, 'repo')}/trunk/src/third.c"`, { stdio: 'ignore' });
    await processorWith().process({ id: 'manual2', data: { projectId: projectRow.id }, attemptsMade: 1 } as never);
    const proj = (await ds.query(`SELECT * FROM projects WHERE slug='it-anon'`))[0];
    expect(proj.last_synced_rev).toBe(3);
    const n = await ds.query(`SELECT count(*)::int AS n FROM commits WHERE project_id=$1`, [projectRow.id]);
    expect(n[0].n).toBe(3);
    // 真实 svn 输出（U 状态行 + Updated to revision）必须被闸门识别为「有变更」→ 只置 index_dirty=true
    // 并写 defer 审计；codegraph sync 由每日 02:00 的 index-sync 任务负责，不在 watch 管道里跑
    const idx = await ds.query(
      `SELECT status, detail FROM sync_events WHERE project_id=$1 AND kind='index' ORDER BY id`,
      [projectRow.id],
    );
    expect(idx.some((e: { status: string; detail: { op?: string } }) => e.status === 'info' && e.detail?.op === 'defer')).toBe(true);
    expect(idx.some((e: { detail: { op?: string } }) => e.detail?.op === 'sync')).toBe(false);
    expect(proj.index_dirty).toBe(true);
  }, 300_000);

  /** 索引行读取：按 path 升序（目录行与文件行同表同序，便于逐字比对） */
  const indexRows = async (): Promise<Array<{ path: string; revision: number }>> =>
    ds.query(
      `SELECT path, revision FROM file_last_commits WHERE project_id=$1 ORDER BY path`,
      [projectRow.id],
    );

  it('最后提交索引：写入文件与祖先目录，目录 revision 取子树最新', async () => {
    expect(await indexRows()).toEqual([
      { path: 'src', revision: 3 },
      { path: 'src/main.c', revision: 1 },
      { path: 'src/third.c', revision: 3 },
      { path: 'src/util.c', revision: 2 },
    ]);
  });

  it('存量回填：最大 revision 缺口可检出，补齐且重复执行幂等', async () => {
    // 删除最高 revision 的索引行，制造 Design §5.1 能检出的「部分行缺口」
    // （缺口判定只比较 max(file_last_commits.revision) 与 max(commits.revision)）
    await ds.query(`DELETE FROM file_last_commits WHERE project_id=$1 AND revision=3`, [projectRow.id]);
    expect((await indexRows()).some((r: { revision: number }) => r.revision === 3)).toBe(false);

    // 补一笔 revision=4 的提交，其 changed_files 指向**项目外路径**
    // （resolveProjectPath 返回 null ⇒ 不产生任何索引行）。
    // 目的：让 max(commits.revision)=4 永久高于 max(file_last_commits.revision)=3，
    // 项目两次都在缺口集合里 —— 否则第二次 run() 根本不执行，幂等断言会空转。
    // raw path 不能含 `trunk` 段（项目仓库相对路径 = `trunk`），否则会被归一成项目内路径。
    await ds.query(
      `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
       VALUES ($1, 4, 'a', '2026-01-04T00:00:00Z', 'outside change', $2)`,
      [projectRow.id, JSON.stringify(['/other/outside.c'])],
    );

    const processor = processorWith();
    const run = () => runFileLastCommitBackfill(ds, processor);

    await run();
    const afterFirst = await indexRows();
    expect(afterFirst).toEqual([
      { path: 'src', revision: 3 },
      { path: 'src/main.c', revision: 1 },
      { path: 'src/third.c', revision: 3 },
      { path: 'src/util.c', revision: 2 },
    ]);

    // 审计计数：证明第二次 run() **确实执行了**（否则下面的幂等断言是空转的假保证）
    const countBackfillAudits = async (): Promise<number> => {
      const r = await ds.query(
        `SELECT count(*)::int AS n FROM sync_events
         WHERE project_id=$1 AND kind='svn' AND status='info'
           AND detail->>'phase'='file-revisions-backfill'`,
        [projectRow.id],
      );
      return r[0].n;
    };
    const auditsBefore = await countBackfillAudits();
    await run();
    expect(await indexRows()).toEqual(afterFirst);
    expect(await countBackfillAudits()).toBe(auditsBefore + 1);

    const audit = await ds.query(
      `SELECT detail FROM sync_events
       WHERE project_id=$1 AND kind='svn' AND status='info'
         AND detail->>'phase'='file-revisions-backfill'
       ORDER BY id DESC LIMIT 1`,
      [projectRow.id],
    );
    expect(audit[0].detail).toMatchObject({ phase: 'file-revisions-backfill', scanned: 4 });
    expect(audit[0].detail.written).toBeGreaterThan(0);
  }, 300_000);

  it('凭据项目：api 侧写入的密文经 worker 解密可用，DB 无明文', async () => {
    const credProj = (await ds.query(`SELECT * FROM projects WHERE slug='it-cred'`))[0];
    const raw = JSON.stringify({ username: 'ituser', password: 'itpass' });
    expect(credProj.cred_enc).not.toContain('itpass');
    expect(credProj.cred_enc).not.toBe(raw);
    const cipher = createCredentialCipher(Buffer.alloc(32, 3).toString('base64'));
    expect(cipher.decrypt({ enc: credProj.cred_enc, iv: credProj.cred_iv, tag: credProj.cred_tag })).toBe(raw);
  });

  it('掩码：cred_username_masked 为首字符***，不落全名', async () => {
    const credProj = (await ds.query(`SELECT * FROM projects WHERE slug='it-cred'`))[0];
    expect(credProj.cred_username_masked).toBe('i***');
    expect(credProj.cred_username_masked).not.toContain('ituser');
  });

  it('并发触发去重：同 jobId 两连发（真实 Redis db15），仅一个任务执行', async () => {
    const cfg = loadPlatformConfig(root);
    const conn = { host: cfg.redis.host, port: cfg.redis.port, db: 15 };
    const queue = new Queue(QUEUE_SVN_SYNC, { connection: conn });
    await queue.waitUntilReady();
    let processedJobs = 0;
    const worker = new Worker(QUEUE_SVN_SYNC, async () => { processedJobs += 1; await new Promise((r) => setTimeout(r, 300)); }, { connection: conn });
    await worker.waitUntilReady();

    const jobId = syncJobId(projectRow.id);
    await queue.add(QUEUE_SVN_SYNC, { projectId: projectRow.id }, { jobId, attempts: 1 });
    await queue.add(QUEUE_SVN_SYNC, { projectId: projectRow.id }, { jobId, attempts: 1 }); // 同 jobId 第二发
    await new Promise((r) => setTimeout(r, 1500));

    expect(processedJobs).toBe(1); // 第二发被 jobId 去重
    await worker.close();
    await queue.close();
    await new Redis(conn.port, conn.host, { db: 15 }).flushdb();
  }, 60_000);

  it('svn 失败四分类落库：不可达 URL 的错误审计含 kind', async () => {
    await ds.query(`INSERT INTO projects (product_id, slug, name, svn_url, status) VALUES ($1,'it-bad','坏项目','https://127.0.0.1:9/svn/nope','creating')`, [productRow.id]);
    const bad = (await ds.query(`SELECT id FROM projects WHERE slug='it-bad'`))[0];
    try { await processorWith().process({ id: 'm3', data: { projectId: bad.id }, attemptsMade: 1 } as never); } catch { /* 预期抛错 */ }
    const events = await ds.query(`SELECT kind, status, detail FROM sync_events WHERE project_id=$1 ORDER BY id DESC LIMIT 1`, [bad.id]);
    expect(events[0].kind).toBe('svn');
    expect(events[0].status).toBe('error');
    expect(['network', 'cert', 'auth', 'other']).toContain(events[0].detail?.kind);
  }, 120_000);
});
