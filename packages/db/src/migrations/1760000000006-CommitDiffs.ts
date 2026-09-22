import { MigrationInterface, QueryRunner } from 'typeorm';

/** 历史页 diff 按需落库：api 容器 svn 必败（E230001 弱证书族），「查看 diff/对比」改为
 *  宿主 worker 异步拉取（commit-diff 队列）落本表，api 只读 + 未命中入队回 202。
 *  (project_id, kind, from_rev, to_rev) 唯一：kind='rev' 单提交（from=rev-1）、
 *  kind='range' compare；status='error' 行是 worker 拉取失败的记录（冷却窗内不重试），
 *  files 与 shared/diff.ts 的 DiffFile[] 同形、项目相对 path。 */
export class CommitDiffs1760000000006 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE commit_diffs (
      id SERIAL PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind VARCHAR(8) NOT NULL,
      from_rev INTEGER NOT NULL,
      to_rev INTEGER NOT NULL,
      files JSONB NOT NULL DEFAULT '[]',
      status VARCHAR(8) NOT NULL DEFAULT 'ok',
      error_text TEXT,
      fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CONSTRAINT ux_commit_diffs UNIQUE (project_id, kind, from_rev, to_rev)
    )`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS commit_diffs`);
  }
}
