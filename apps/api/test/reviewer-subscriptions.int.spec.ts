import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig } from '@kb/shared';
import { syncReviewerSubscriptions } from '../src/projects/reviewer-subscriptions';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * 评审人自动订阅同步（task 2.2）service 级集成：直打真 PG，不需要 Nest app；
 * beforeAll 环境准备同 reviews-state 样板：mkdtempSync + KB_PG_DB='kb_test' + runMigrations。
 *
 * 核心不变量：owns=false 的映射行对应的订阅（用户自建）永不误删；owns=true 移出时连订阅一起删。
 */
d('评审人自动订阅同步 syncReviewerSubscriptions（集成）', () => {
  let tmp: string;
  let ds: DataSource;
  let projectId: number;
  let ua: number;   // it-mrc-sub-a（user）
  let ub: number;   // it-mrc-sub-b（user）

  // brief 原稿 linkOf 的 SQL 把两个条件都写成了 $1（笔误自检已指明），落地按两参修正
  const linkOf = async (uid: number) =>
    (await ds.query(`SELECT source, owns_subscription FROM reviewer_subscription_links WHERE project_id=$1 AND user_id=$2`, [projectId, uid]))[0];
  const subOf = async (uid: number) =>
    (await ds.query(`SELECT id FROM subscriptions WHERE project_id=$1 AND user_id=$2 AND path_pattern=''`, [projectId, uid]))[0];

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-mrc-sub-'));
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 本任务不碰 svn，绝不写真实 products/
    process.env.KB_MASTER_KEY = Buffer.alloc(32, 12).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-mrc-sub-a', 'x', 'user'), ('it-mrc-sub-b', 'x', 'user')
       ON CONFLICT (username) DO UPDATE SET role = EXCLUDED.role`,
    );
    const idOf = async (u: string): Promise<number> => (await ds.query(`SELECT id FROM users WHERE username=$1`, [u]))[0].id;
    ua = await idOf('it-mrc-sub-a');
    ub = await idOf('it-mrc-sub-b');

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-mrc-sub-p','自动订阅集成产品') ON CONFLICT (slug) DO NOTHING`);
    await ds.query(`DELETE FROM projects WHERE slug = 'it-mrc-sub-main'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-mrc-sub-main', '自动订阅主项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-mrc-sub-p'`,
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-mrc-sub-main'`))[0].id;
  }, 180_000);

  afterAll(async () => {
    if (ds) {
      // project 先删（级联清 reviewer_subscription_links / subscriptions；links 对 users 无级联，须先于 users）
      await ds.query(`DELETE FROM projects WHERE slug='it-mrc-sub-main'`).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username LIKE 'it-mrc-sub-%'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
    rmSync(tmp, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await ds.query(`DELETE FROM reviewer_subscription_links WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM subscriptions WHERE project_id=$1 AND path_pattern=''`, [projectId]);
    // 跨面用例（5.1 并集口径）的夹具复位：路由成员与默认名单也是收敛判定的输入，一并复位
    await ds.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]);
    await ds.query(`UPDATE projects SET default_reviewer_ids=NULL WHERE id=$1`, [projectId]);
  });

  it('名单写入 → 订阅 + owns=true；移出 → 两者皆删；留任者不受影响', async () => {
    await syncReviewerSubscriptions(ds as never, projectId, [ua, ub], 'list');
    expect(await subOf(ua)).toBeTruthy();
    expect(await linkOf(ua)).toMatchObject({ source: 'list', owns_subscription: true });
    await syncReviewerSubscriptions(ds as never, projectId, [ub], 'list');
    expect(await subOf(ua)).toBeUndefined();
    expect(await linkOf(ua)).toBeUndefined();
    expect(await subOf(ub)).toBeTruthy();
  });

  it('用户自建订阅 → 只记映射 owns=false；移出后订阅行保留', async () => {
    await ds.query(`INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,'')`, [ua, projectId]);
    await syncReviewerSubscriptions(ds as never, projectId, [ua], 'route');
    expect(await linkOf(ua)).toMatchObject({ source: 'route', owns_subscription: false });
    await syncReviewerSubscriptions(ds as never, projectId, [], 'route');
    expect(await subOf(ua)).toBeTruthy();            // 自建永不误删
    expect(await linkOf(ua)).toBeUndefined();
  });

  it('list 与 route 先后写：source 后写胜出（单行映射），订阅恒 1 行', async () => {
    await syncReviewerSubscriptions(ds as never, projectId, [ua], 'list');
    await syncReviewerSubscriptions(ds as never, projectId, [ua], 'route');
    expect(await linkOf(ua)).toMatchObject({ source: 'route' });
    const n = (await ds.query(`SELECT count(*)::int AS n FROM subscriptions WHERE project_id=$1 AND user_id=$2 AND path_pattern=''`, [projectId, ua]))[0];
    expect(n.n).toBe(1);
  });

  // 5.1 审查 IMPORTANT 回归：订阅不变式 = 在「默认名单 ∪ 任一现存路由成员」。
  // 任一面保存不得把「仅在另一面」的成员当移出者，连订阅带映射误删。
  it('跨面回归①：名单面建 A 代建订阅后，保存不含 A 的路由 → A 订阅与映射仍在', async () => {
    // A 仅在默认名单：名单保存建立代建订阅（owns=true）
    await ds.query(`UPDATE projects SET default_reviewer_ids=$2 WHERE id=$1`, [projectId, [ua]]);
    await syncReviewerSubscriptions(ds as never, projectId, [ua], 'list');
    expect(await subOf(ua)).toBeTruthy();
    expect(await linkOf(ua)).toMatchObject({ source: 'list', owns_subscription: true });
    // 路由保存（先落库）只含 B——A 不得被当移出者误删
    await ds.query(
      `INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1,'app/**',$2,100)`,
      [projectId, [ub]],
    );
    await syncReviewerSubscriptions(ds as never, projectId, [ub], 'route');
    expect(await subOf(ua)).toBeTruthy();
    // 另一面成员的映射行不动：不删、不改 source、owns 沿用
    expect(await linkOf(ua)).toMatchObject({ source: 'list', owns_subscription: true });
    // 本面新成员照常代建
    expect(await subOf(ub)).toBeTruthy();
    expect(await linkOf(ub)).toMatchObject({ source: 'route', owns_subscription: true });
  });

  it('跨面回归②：路由面建 B 代建订阅后，保存不含 B 的名单 → B 订阅与映射仍在', async () => {
    // B 仅在路由规则：路由保存建立代建订阅（owns=true）
    await ds.query(
      `INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1,'app/**',$2,100)`,
      [projectId, [ub]],
    );
    await syncReviewerSubscriptions(ds as never, projectId, [ub], 'route');
    expect(await subOf(ub)).toBeTruthy();
    expect(await linkOf(ub)).toMatchObject({ source: 'route', owns_subscription: true });
    // 名单保存不含 B——B 不得被当移出者误删
    await ds.query(`UPDATE projects SET default_reviewer_ids=$2 WHERE id=$1`, [projectId, [ua]]);
    await syncReviewerSubscriptions(ds as never, projectId, [ua], 'list');
    expect(await subOf(ub)).toBeTruthy();
    // 另一面成员的映射行不动：不删、不改 source、owns 沿用
    expect(await linkOf(ub)).toMatchObject({ source: 'route', owns_subscription: true });
    // 本面新成员照常代建
    expect(await subOf(ua)).toBeTruthy();
    expect(await linkOf(ua)).toMatchObject({ source: 'list' });
  });
});
