import { MigrationInterface, QueryRunner } from 'typeorm';

/** ai-qa-and-mcp：QA 问答（会话 / 消息 / 缓存）与 MCP 个人访问令牌的存储层，新增 4 张表。 */
export class AiQaMcp1760000000003 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE qa_sessions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title VARCHAR(120) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);

    await q.query(`CREATE TABLE qa_messages (
      id SERIAL PRIMARY KEY,
      session_id INTEGER NOT NULL REFERENCES qa_sessions(id) ON DELETE CASCADE,
      role VARCHAR(9) NOT NULL CONSTRAINT ck_qa_messages_role CHECK (role IN ('user','assistant')),
      content TEXT NOT NULL,
      citations JSONB,
      cached BOOLEAN NOT NULL DEFAULT false,
      degraded BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    // 会话内按 (session_id, id) 顺序取消息，覆盖「历史 ≤6 轮」的读取路径
    await q.query(`CREATE INDEX ix_qa_messages_session ON qa_messages (session_id, id)`);

    await q.query(`CREATE TABLE qa_cache (
      key CHAR(64) PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      question TEXT NOT NULL,
      history_fingerprint CHAR(64) NOT NULL,
      answer TEXT NOT NULL,
      citations JSONB,
      max_rev INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    // 缓存清理按项目 + 时间扫旧记录
    await q.query(`CREATE INDEX ix_qa_cache_project_created ON qa_cache (project_id, created_at)`);

    await q.query(`CREATE TABLE personal_access_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(64) NOT NULL,
      token_hash CHAR(64) NOT NULL,
      prefix VARCHAR(12) NOT NULL,
      last_used_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ux_pat_token_hash UNIQUE (token_hash)
    )`);
    await q.query(`CREATE INDEX ix_pat_user ON personal_access_tokens (user_id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // 索引随其表建立，故随其表撤销；表按建立的精确逆序删除
    await q.query(`DROP INDEX IF EXISTS ix_pat_user`);
    await q.query(`DROP TABLE IF EXISTS personal_access_tokens`);
    await q.query(`DROP INDEX IF EXISTS ix_qa_cache_project_created`);
    await q.query(`DROP TABLE IF EXISTS qa_cache`);
    await q.query(`DROP INDEX IF EXISTS ix_qa_messages_session`);
    await q.query(`DROP TABLE IF EXISTS qa_messages`);
    await q.query(`DROP TABLE IF EXISTS qa_sessions`);
  }
}
