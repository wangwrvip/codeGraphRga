import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPlatformConfig } from '@kb/shared';
import { createDataSource } from '../src/data-source';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/** 迁移 1760000000003（QA 会话/消息/缓存/PAT 四表）的集成验证：真实 PG kb_test。 */
d('迁移 1760000000003 AiQaMcp（集成：真实 PG kb_test）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });

  // 满足外键所需的基线行（products/projects/users），afterAll 倒序清理
  const tag = `qa_it_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
  let productId = 0;
  let projectId = 0;
  let userId = 0;

  beforeAll(async () => {
    await ds.initialize();
    const p = await ds.query(`INSERT INTO products (slug, name) VALUES ($1, $2) RETURNING id`, [
      `${tag}_prod`,
      'QA 迁移集成测试产品',
    ]);
    productId = p[0].id;
    const prj = await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url) VALUES ($1, $2, $3, $4) RETURNING id`,
      [productId, `${tag}_proj`, 'QA 迁移集成测试项目', 'svn://qa-it/invalid'],
    );
    projectId = prj[0].id;
    const u = await ds.query(`INSERT INTO users (username, password_hash, role) VALUES ($1, $2, 'admin') RETURNING id`, [
      `${tag}_user`,
      'x',
    ]);
    userId = u[0].id;
  });

  afterAll(async () => {
    // 外键倒序清理：qa_* 行随项目级联删除
    if (projectId) await ds.query(`DELETE FROM projects WHERE id = $1`, [projectId]);
    if (userId) await ds.query(`DELETE FROM users WHERE id = $1`, [userId]);
    if (productId) await ds.query(`DELETE FROM products WHERE id = $1`, [productId]);
    await ds.destroy();
  });

  it('up() 后 4 张新表存在', async () => {
    await ds.runMigrations();
    // 直查新表：迁移缺失时 PG 抛 relation "qa_sessions" does not exist（本用例的 RED 判据）
    await ds.query(`SELECT id FROM qa_sessions LIMIT 0`);
    const r = await ds.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
    const names = r.map((x: { table_name: string }) => x.table_name);
    for (const t of ['qa_sessions', 'qa_messages', 'qa_cache', 'personal_access_tokens']) {
      expect(names).toContain(t);
    }
  });

  it('qa_messages 的 role CHECK 生效', async () => {
    const s = await ds.query(
      `INSERT INTO qa_sessions (user_id, project_id, title) VALUES ($1, $2, $3) RETURNING id`,
      [userId, projectId, 'role CHECK 用会话'],
    );
    const sessionId = s[0].id;
    // 合法角色 user / assistant 可正常写入
    await ds.query(`INSERT INTO qa_messages (session_id, role, content) VALUES ($1, 'user', $2)`, [sessionId, '合法角色样本']);
    await ds.query(`INSERT INTO qa_messages (session_id, role, content) VALUES ($1, 'assistant', $2)`, [
      sessionId,
      '合法角色样本',
    ]);
    // 非法角色被 CHECK 约束 ck_qa_messages_role 拒绝
    await expect(
      ds.query(`INSERT INTO qa_messages (session_id, role, content) VALUES ($1, 'system', $2)`, [sessionId, '非法角色']),
    ).rejects.toThrow(/ck_qa_messages_role/);
  });

  it('pat 的 token_hash 唯一约束生效', async () => {
    const hash = 'a'.repeat(64);
    await ds.query(`INSERT INTO personal_access_tokens (user_id, name, token_hash, prefix) VALUES ($1, $2, $3, $4)`, [
      userId,
      '唯一约束样本',
      hash,
      'kbp_aaaa',
    ]);
    // 同一 token_hash 第二次插入被 ux_pat_token_hash 拒绝
    await expect(
      ds.query(`INSERT INTO personal_access_tokens (user_id, name, token_hash, prefix) VALUES ($1, $2, $3, $4)`, [
        userId,
        '唯一约束重复',
        hash,
        'kbp_aaaa',
      ]),
    ).rejects.toThrow(/ux_pat_token_hash/);
  });

  it('三个新索引存在且 qa_messages 索引列序为 session_id 在前', async () => {
    const r = await ds.query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
       AND tablename IN ('qa_messages', 'qa_cache', 'personal_access_tokens')`,
    );
    const names = r.map((x: { indexname: string }) => x.indexname);
    for (const n of ['ix_qa_messages_session', 'ix_qa_cache_project_created', 'ix_pat_user']) {
      expect(names).toContain(n);
    }
    const msg = r.find((x: { indexname: string }) => x.indexname === 'ix_qa_messages_session') as {
      indexdef: string;
    };
    expect(msg.indexdef).toContain('(session_id, id)');
  });

  it('runMigrations 二次执行为 no-op', async () => {
    const executed = await ds.runMigrations();
    expect(executed).toHaveLength(0);
  });

  it('down() 完整回滚后再 up 恢复（同库最后跑）', async () => {
    // 栈顶已叠 0004（SvnMtlsCred）与 0005（ReviewFiles）：连撤三次，使回滚目标仍是本迁移 0003
    await ds.undoLastMigration();
    await ds.undoLastMigration();
    await ds.undoLastMigration();
    const r = await ds.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
    const names = r.map((x: { table_name: string }) => x.table_name);
    for (const t of ['qa_sessions', 'qa_messages', 'qa_cache', 'personal_access_tokens']) {
      expect(names).not.toContain(t);
    }
    // 恢复：重新应用迁移，避免影响其它集成套件
    const reexecuted = await ds.runMigrations();
    expect(reexecuted.map((m: { name: string }) => m.name)).toContain('AiQaMcp1760000000003');
    await ds.query(`SELECT id FROM qa_sessions LIMIT 0`);
  });
});
