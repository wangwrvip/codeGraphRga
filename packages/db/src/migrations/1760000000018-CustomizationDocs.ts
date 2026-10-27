import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 定制文档平台上传件（customization-docs）：表只存元数据，文件二进制在 uploads 根
 *  （apps/api doc-storage.service，KB_UPLOAD_ROOT）。存储键 = 相对 uploads 根的 POSIX 路径
 *  `customizations/<project_id>/<customization_id>/<uuid>.<ext>`，路径段全部服务端生成。
 *  不 FK projects（经条目可达；与 customization_revisions 的冗余 project_id 场景不同——design §8）。
 *  ON DELETE CASCADE：删条目级联删行；物理文件由孤儿清扫回收（deferred 是定稿语义）。 */
export class CustomizationDocs1760000000018 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE customization_docs (
  id SERIAL PRIMARY KEY,
  customization_id INTEGER NOT NULL REFERENCES customizations(id) ON DELETE CASCADE,
  filename VARCHAR(255) NOT NULL CHECK (filename <> ''),
  storage_key VARCHAR(512) NOT NULL UNIQUE,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  content_type VARCHAR(128),
  sha256 CHAR(64) NOT NULL,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
)`);
    await q.query(`CREATE INDEX ix_customization_docs_entry ON customization_docs(customization_id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE customization_docs`);
  }
}
