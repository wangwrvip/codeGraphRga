import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPlatformConfig } from '@kb/shared';
import { createDataSource } from '../src/data-source';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

// 1760000000002 引入的 7 张新表与 projects 的 13 个新列（列名以迁移 DDL 为准）
const NEW_TABLES = [
  'notification_channels',
  'subscriptions',
  'user_notify_prefs',
  'notifications',
  'reviews',
  'review_comments',
  'review_routes',
];
const NEW_PROJECT_COLUMNS = [
  'watch_interval_sec',
  'hook_token_enc',
  'hook_token_iv',
  'hook_token_tag',
  'hook_token_masked',
  'quiet_hours',
  'auto_review',
  'default_reviewer_ids',
  'review_timeout_hours',
  'review_escalate_hours',
  'ai_review_enabled',
  'ai_engine',
  'llm_summary_enabled',
];
// 表名 → 精确列集合（T3–T19 的实体映射依赖这些列名，多一列少一列都算回归）
const NEW_TABLE_COLUMNS: Record<string, string[]> = {
  notification_channels: [
    'id', 'project_id', 'kind', 'config_enc', 'config_iv', 'config_tag', 'masked_hint', 'enabled', 'created_at', 'updated_at',
  ],
  subscriptions: ['id', 'user_id', 'project_id', 'path_pattern', 'created_at'],
  user_notify_prefs: ['id', 'user_id', 'kind', 'address', 'created_at', 'updated_at'],
  notifications: ['id', 'user_id', 'project_id', 'title', 'body', 'link', 'level', 'read_at', 'created_at'],
  reviews: [
    'id', 'project_id', 'revision', 'status', 'assignee_ids', 'default_reviewer_ids',
    'created_at', 'decided_at', 'decided_by', 'ai_state', 'ai_engine', 'ai_error',
  ],
  review_comments: ['id', 'review_id', 'path', 'line', 'body', 'author_id', 'source', 'engine', 'created_at'],
  review_routes: ['id', 'project_id', 'pattern', 'reviewer_ids', 'priority', 'created_at'],
};

d('迁移 1760000000002：评审/通知/订阅表与项目配置列（集成：真实 PG kb_test）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });
  let projectId: number;
  let userId: number;

  const tableNames = async (): Promise<string[]> => {
    const r = await ds.query(`SELECT tablename FROM pg_tables WHERE schemaname='public'`);
    return r.map((x: { tablename: string }) => x.tablename);
  };
  const projectColumns = async (): Promise<string[]> => {
    const r = await ds.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='projects'`,
    );
    return r.map((x: { column_name: string }) => x.column_name);
  };
  const newReview = async (revision: number): Promise<number> => {
    const r = await ds.query(`INSERT INTO reviews (project_id, revision) VALUES ($1,$2) RETURNING id`, [projectId, revision]);
    return r[0].id;
  };

  beforeAll(async () => {
    await ds.initialize();
    await ds.runMigrations();
    await ds.query(`INSERT INTO products (slug, name) VALUES ('cnr-products','提交通知评审夹具产品') ON CONFLICT (slug) DO NOTHING`);
    const prod = (await ds.query(`SELECT id FROM products WHERE slug='cnr-products'`))[0];
    await ds.query(`DELETE FROM projects WHERE slug LIKE 'cnr-%'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status) VALUES ($1,'cnr-p1','夹具项目','file:///tmp/cnr','creating')`,
      [prod.id],
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='cnr-p1'`))[0].id;
    await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ('cnr-user','x','user') ON CONFLICT (username) DO NOTHING`);
    userId = (await ds.query(`SELECT id FROM users WHERE username='cnr-user'`))[0].id;
  }, 120_000);

  afterAll(async () => {
    try {
      const swallow = () => undefined; // 清理失败不应掩盖真正的断言失败
      await ds.query(`DELETE FROM subscriptions WHERE user_id=$1`, [userId]).catch(swallow);
      await ds.query(`DELETE FROM user_notify_prefs WHERE user_id=$1`, [userId]).catch(swallow);
      await ds.query(`DELETE FROM notifications WHERE user_id=$1`, [userId]).catch(swallow);
      await ds.query(`DELETE FROM projects WHERE slug LIKE 'cnr-%'`).catch(swallow);
      await ds.query(`DELETE FROM users WHERE username='cnr-user'`).catch(swallow);
      await ds.query(`DELETE FROM products WHERE slug='cnr-products'`).catch(swallow);
    } finally {
      await ds.destroy();
    }
  });

  it('up() 后 7 张新表与 projects 的新列都存在', async () => {
    const tables = await tableNames();
    for (const t of NEW_TABLES) expect(tables).toContain(t);

    const cols = await projectColumns();
    for (const c of NEW_PROJECT_COLUMNS) expect(cols).toContain(c);

    // 新表列集合精确匹配（多列/少列/拼错均为回归）
    for (const [table, expected] of Object.entries(NEW_TABLE_COLUMNS)) {
      const r = await ds.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`,
        [table],
      );
      const actual = r.map((x: { column_name: string }) => x.column_name).sort();
      expect(actual).toEqual([...expected].sort());
    }
  });

  it('subscriptions 有 project_id 前导索引（通知扇出按 project 等值查询用）', async () => {
    // 唯一约束 (user_id, project_id, path_pattern) 前导列是 user_id，
    // 扇出查询 WHERE project_id = $1 用不上它，必须另有 project_id 前导索引。
    const rows = await ds.query(
      `SELECT indexdef FROM pg_indexes
       WHERE schemaname='public' AND tablename='subscriptions' AND indexname='ix_subscriptions_project'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].indexdef).toMatch(/\(project_id\)/);
  });

  it('reviews 唯一约束 (project_id, revision) 生效', async () => {
    await newReview(9001);
    await expect(newReview(9001)).rejects.toThrow(/ux_reviews_project_revision/);
  });

  it('review_comments 的两条 CHECK 生效', async () => {
    const reviewId = await newReview(9002);

    // ① 只给 path 不给 line → 违反 ck_review_comments_anchor
    await expect(
      ds.query(`INSERT INTO review_comments (review_id, path, body, author_id) VALUES ($1,'/a.c','x',$2)`, [reviewId, userId]),
    ).rejects.toThrow(/ck_review_comments_anchor/);

    // ② source='ai' 且 author_id 非空 → 违反 ck_review_comments_source
    await expect(
      ds.query(`INSERT INTO review_comments (review_id, body, author_id, source) VALUES ($1,'x',$2,'ai')`, [reviewId, userId]),
    ).rejects.toThrow(/ck_review_comments_source/);

    // ③ source='human' 且 author_id 为空 → 违反 ck_review_comments_source
    await expect(
      ds.query(`INSERT INTO review_comments (review_id, body, source) VALUES ($1,'x','human')`, [reviewId]),
    ).rejects.toThrow(/ck_review_comments_source/);

    // ④ 合法 AI 评论：path/line 都空 + author_id 空 + source='ai'
    const rows = await ds.query(
      `INSERT INTO review_comments (review_id, body, source, engine) VALUES ($1,'AI 结论','ai','llm-rag') RETURNING id`,
      [reviewId],
    );
    expect(rows[0].id).toBeGreaterThan(0);
  });

  it(`subscriptions 唯一约束容忍 path_pattern=''`, async () => {
    await ds.query(`INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,'')`, [userId, projectId]);
    await expect(
      ds.query(`INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,'')`, [userId, projectId]),
    ).rejects.toThrow(/ux_subscriptions_user_project_pattern/);
  });

  it('projects 新列默认值正确', async () => {
    const prod = (await ds.query(`SELECT id FROM products WHERE slug='cnr-products'`))[0];
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status) VALUES ($1,'cnr-defaults','默认值项目','file:///tmp/cnr2','creating')`,
      [prod.id],
    );
    const row = (await ds.query(`SELECT * FROM projects WHERE slug='cnr-defaults'`))[0];
    expect(row.auto_review).toBe(false);
    expect(row.ai_review_enabled).toBe(false);
    expect(row.ai_engine).toBe('llm-rag');
    expect(row.llm_summary_enabled).toBe(false);
    // 可空列默认 NULL
    expect(row.watch_interval_sec).toBeNull();
    expect(row.quiet_hours).toBeNull();
    expect(row.default_reviewer_ids).toBeNull();
    expect(row.hook_token_masked).toBeNull();
  });

  it('up() 幂等可重跑：迁移记录与实际迁移文件一致，第二次为 no-op', async () => {
    const before = await ds.query(`SELECT name FROM migrations ORDER BY id`);
    const names = before.map((x: { name: string }) => x.name);
    expect(names).toEqual([
      'InitFoundation1760000000000',
      'ProjectsSlugComposite1760000000001',
      'CommitNotifyReview1760000000002',
      'AiQaMcp1760000000003',
      'SvnMtlsCred1760000000004',
      'ReviewFiles1760000000005',
    ]);

    await ds.runMigrations(); // 已记录 → 空操作
    const after = await ds.query(`SELECT name FROM migrations ORDER BY id`);
    expect(after.map((x: { name: string }) => x.name)).toEqual(names);
  });

  // 必须最后执行：down() 会删除新表与项目新列，之后立刻 up() 恢复，避免影响其它集成套件
  it('down() 可完整回滚，且可再次 up() 恢复', async () => {
    try {
      // 连续回滚四次：先撤 0005（ReviewFiles）、0004（SvnMtlsCred）、0003（AiQaMcp），
      // 再撤 0002（CommitNotifyReview），使本用例验证的回滚目标仍是 0002
      await ds.undoLastMigration();
      await ds.undoLastMigration();
      await ds.undoLastMigration();
      await ds.undoLastMigration();

      const tables = await tableNames();
      for (const t of NEW_TABLES) expect(tables).not.toContain(t);
      const cols = await projectColumns();
      for (const c of NEW_PROJECT_COLUMNS) expect(cols).not.toContain(c);
      // 既有表不受影响
      expect(tables).toEqual(expect.arrayContaining(['users', 'products', 'projects', 'sync_events', 'commits', 'sessions']));
    } finally {
      await ds.runMigrations(); // 无条件恢复，保证后续集成套件可用
    }

    const tables = await tableNames();
    for (const t of NEW_TABLES) expect(tables).toContain(t);
    const cols = await projectColumns();
    for (const c of NEW_PROJECT_COLUMNS) expect(cols).toContain(c);
  });
});
