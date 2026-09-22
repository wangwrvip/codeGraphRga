import { MigrationInterface, QueryRunner } from 'typeorm';

/** 评审变更文件落库：diff 由 worker（宿主 svn 可达）在建评审时拉取并按文件存为结构化 hunks。
 *  背景：api 容器对弱证书 SVN 服务器必然 E230001，评审页无法实时拉 diff——落库后 api 只读库。
 *  path 为项目相对口径（与 review_comments.path / diff 解析结果一致）；hunks 与
 *  shared/diff.ts 的 DiffHunk[] 同形，api 可直接透出给前端 side-by-side 渲染。
 *  容量纪律见 shared/constants.ts：单文件超 REVIEW_FILE_MAX_BYTES 截尾（is_truncated），
 *  单评审超总预算只存元数据（skipped）——r4161 实测 2059 文件 / 17.5MB 原始 diff。 */
export class ReviewFiles1760000000005 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE review_files (
      id SERIAL PRIMARY KEY,
      review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
      path VARCHAR(512) NOT NULL,
      additions INTEGER NOT NULL DEFAULT 0,
      deletions INTEGER NOT NULL DEFAULT 0,
      is_binary BOOLEAN NOT NULL DEFAULT false,
      is_truncated BOOLEAN NOT NULL DEFAULT false,
      skipped BOOLEAN NOT NULL DEFAULT false,
      hunks JSONB NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ux_review_files_review_path UNIQUE (review_id, path)
    )`);
    // (review_id, id) 而非 (review_id, path)：列表按插入序（= svn diff 的文件序）稳定展示
    await q.query(`CREATE INDEX ix_review_files_review ON review_files (review_id, id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS ix_review_files_review`);
    await q.query(`DROP TABLE IF EXISTS review_files`);
  }
}
