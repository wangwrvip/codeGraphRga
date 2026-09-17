import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitFoundation1760000000000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(64) NOT NULL UNIQUE,
      password_hash VARCHAR(100) NOT NULL,
      role VARCHAR(16) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE TABLE products (
      id SERIAL PRIMARY KEY,
      slug VARCHAR(64) NOT NULL UNIQUE,
      name VARCHAR(128) NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE TABLE projects (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
      slug VARCHAR(64) NOT NULL UNIQUE,
      name VARCHAR(128) NOT NULL,
      svn_url VARCHAR(512) NOT NULL,
      cred_enc TEXT,
      cred_iv VARCHAR(24),
      cred_tag VARCHAR(32),
      cred_username_masked VARCHAR(80),
      has_cert BOOLEAN NOT NULL DEFAULT false,
      cert_enc TEXT,
      cert_iv VARCHAR(24),
      cert_tag VARCHAR(32),
      last_synced_rev INTEGER,
      status VARCHAR(16) NOT NULL DEFAULT 'creating',
      index_status VARCHAR(16) NOT NULL DEFAULT 'pending',
      error_msg TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE TABLE sync_events (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind VARCHAR(16) NOT NULL,
      status VARCHAR(16) NOT NULL,
      detail JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX ix_sync_events_project ON sync_events (project_id, id DESC)`);
    await q.query(`CREATE TABLE commits (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      author VARCHAR(128) NOT NULL,
      commit_date TIMESTAMPTZ NOT NULL,
      message TEXT NOT NULL,
      changed_files JSONB NOT NULL,
      impact JSONB,
      CONSTRAINT ux_commits_project_rev UNIQUE (project_id, revision)
    )`);
    await q.query(`CREATE TABLE sessions (
      sid VARCHAR(64) PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX ix_sessions_expires ON sessions (expires_at)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const t of ['sessions', 'commits', 'sync_events', 'projects', 'products', 'users']) {
      await q.query(`DROP TABLE IF EXISTS ${t}`);
    }
  }
}
