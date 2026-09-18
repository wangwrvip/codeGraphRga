import { MigrationInterface, QueryRunner } from 'typeorm';

/** svn-commit-notify-review：提交监听 / 影响面 / 通知 / 评审 / AI 初审的存储层。
 *  新增 7 张表（通知渠道、订阅、通知偏好、通知、评审批次、评审评论、评审路由），
 *  并给 projects 追加监听/通知/评审/AI 相关配置列。 */
export class CommitNotifyReview1760000000002 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects
      ADD COLUMN watch_interval_sec INTEGER,
      ADD COLUMN hook_token_enc TEXT, ADD COLUMN hook_token_iv VARCHAR(24), ADD COLUMN hook_token_tag VARCHAR(32),
      ADD COLUMN hook_token_masked VARCHAR(80),
      ADD COLUMN quiet_hours JSONB,
      ADD COLUMN auto_review BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN default_reviewer_ids INTEGER[],
      ADD COLUMN review_timeout_hours INTEGER,
      ADD COLUMN review_escalate_hours INTEGER,
      ADD COLUMN ai_review_enabled BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN ai_engine VARCHAR(32) NOT NULL DEFAULT 'llm-rag',
      ADD COLUMN llm_summary_enabled BOOLEAN NOT NULL DEFAULT false`);

    await q.query(`CREATE TABLE notification_channels (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind VARCHAR(16) NOT NULL,
      config_enc TEXT NOT NULL, config_iv VARCHAR(24) NOT NULL, config_tag VARCHAR(32) NOT NULL,
      masked_hint VARCHAR(200) NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ux_notification_channels_project_kind UNIQUE (project_id, kind)
    )`);

    await q.query(`CREATE TABLE subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path_pattern VARCHAR(512) NOT NULL DEFAULT '',   -- '' = 订阅整个项目（PG 中 NULL 不参与唯一约束，故用空串）
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ux_subscriptions_user_project_pattern UNIQUE (user_id, project_id, path_pattern)
    )`);
    // 通知扇出按 project 等值查询；唯一约束前导列是 user_id，用不上，故另建 project_id 前导索引
    await q.query(`CREATE INDEX ix_subscriptions_project ON subscriptions (project_id)`);

    await q.query(`CREATE TABLE user_notify_prefs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind VARCHAR(16) NOT NULL,
      address VARCHAR(256) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ux_user_notify_prefs_user_kind UNIQUE (user_id, kind)
    )`);

    await q.query(`CREATE TABLE notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      title VARCHAR(200) NOT NULL, body TEXT NOT NULL, link VARCHAR(512),
      level VARCHAR(16) NOT NULL DEFAULT 'info',
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX ix_notifications_user_created ON notifications (user_id, id DESC)`);

    await q.query(`CREATE TABLE reviews (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      assignee_ids INTEGER[] NOT NULL DEFAULT '{}',
      default_reviewer_ids INTEGER[],
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      decided_at TIMESTAMPTZ, decided_by INTEGER,
      ai_state VARCHAR(16) NOT NULL DEFAULT 'pending',
      ai_engine VARCHAR(32), ai_error TEXT,
      CONSTRAINT ux_reviews_project_revision UNIQUE (project_id, revision)
    )`);
    await q.query(`CREATE INDEX ix_reviews_status ON reviews (status, id DESC)`);

    await q.query(`CREATE TABLE review_comments (
      id SERIAL PRIMARY KEY,
      review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
      path VARCHAR(512), line INTEGER, body TEXT NOT NULL,
      author_id INTEGER, source VARCHAR(16) NOT NULL DEFAULT 'human', engine VARCHAR(32),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ck_review_comments_anchor CHECK ((path IS NULL) = (line IS NULL)),
      CONSTRAINT ck_review_comments_source CHECK ((source = 'ai') = (author_id IS NULL))
    )`);
    await q.query(`CREATE INDEX ix_review_comments_review ON review_comments (review_id, id)`);

    await q.query(`CREATE TABLE review_routes (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      pattern VARCHAR(512) NOT NULL, reviewer_ids INTEGER[] NOT NULL DEFAULT '{}',
      priority INTEGER NOT NULL DEFAULT 100,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    await q.query(`CREATE INDEX ix_review_routes_project_priority ON review_routes (project_id, priority, id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // 索引随其表建立，故随其表撤销
    await q.query(`DROP INDEX IF EXISTS ix_subscriptions_project`);
    // 再删表（依赖 projects），最后回退 projects 的新列
    for (const t of [
      'review_routes',
      'review_comments',
      'reviews',
      'notifications',
      'user_notify_prefs',
      'subscriptions',
      'notification_channels',
    ]) {
      await q.query(`DROP TABLE IF EXISTS ${t}`);
    }
    await q.query(`ALTER TABLE projects
      DROP COLUMN IF EXISTS watch_interval_sec,
      DROP COLUMN IF EXISTS hook_token_enc, DROP COLUMN IF EXISTS hook_token_iv, DROP COLUMN IF EXISTS hook_token_tag,
      DROP COLUMN IF EXISTS hook_token_masked,
      DROP COLUMN IF EXISTS quiet_hours,
      DROP COLUMN IF EXISTS auto_review,
      DROP COLUMN IF EXISTS default_reviewer_ids,
      DROP COLUMN IF EXISTS review_timeout_hours,
      DROP COLUMN IF EXISTS review_escalate_hours,
      DROP COLUMN IF EXISTS ai_review_enabled,
      DROP COLUMN IF EXISTS ai_engine,
      DROP COLUMN IF EXISTS llm_summary_enabled`);
  }
}
