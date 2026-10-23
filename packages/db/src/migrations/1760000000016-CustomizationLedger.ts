import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 定制台账（平台侧可写）：customizations 条目 + customization_revisions 人工关联的 svn 修订。
 *  条目唯一键是三元组 (project_id, custom_id, models, custom_date)——同号允许多行（型号/日期不同即新条目）；
 *  models 由服务端 trim/去空/去重/排序后落库，保证数组相等判定稳定（PG 数组相等按元素与顺序）。
 *  doc_links 是记录性展示（URL 外链 / svn 路径 mono 文本），不做文档树内容读取。
 *  修订表不 FK 到 commits：commits 是同步管道派生缓存，写入时校验同步状态、读取时 LEFT JOIN。 */
export class CustomizationLedger1760000000016 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE customizations (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      custom_id VARCHAR(64) NOT NULL CHECK (custom_id <> ''),
      models TEXT[] NOT NULL CHECK (cardinality(models) >= 1),   -- array_length 对空数组返回 NULL，CHECK 对 NULL 放行（死约束）
      custom_date DATE NOT NULL,
      summary VARCHAR(2000),
      category VARCHAR(64),
      customer VARCHAR(128),
      status VARCHAR(16) NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','released','closed')),
      release_confirm_by VARCHAR(64),
      release_publish_by VARCHAR(64),
      release_firmware VARCHAR(128),
      release_date DATE,
      doc_links JSONB NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ux_customizations_entry UNIQUE (project_id, custom_id, models, custom_date)
    )`);
    await q.query(`CREATE INDEX ix_customizations_project_status ON customizations(project_id, status)`);
    await q.query(`CREATE TABLE customization_revisions (
      id SERIAL PRIMARY KEY,
      customization_id INTEGER NOT NULL REFERENCES customizations(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK (revision > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ux_customization_revisions_custom_rev UNIQUE (customization_id, revision)
    )`);
    await q.query(`CREATE INDEX ix_customization_revisions_project_rev ON customization_revisions(project_id, revision)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS customization_revisions`);
    await q.query(`DROP TABLE IF EXISTS customizations`);
  }
}
