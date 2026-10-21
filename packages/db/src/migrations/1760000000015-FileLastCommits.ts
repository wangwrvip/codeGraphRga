import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 目录最后提交物化索引：只存 revision，作者/时间/日志读时 join commits。
 *  主键 (project_id, path) 即 /tree 的目录查询索引；path 为项目相对路径。 */
export class FileLastCommits1760000000015 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE file_last_commits (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      revision INTEGER NOT NULL,
      PRIMARY KEY (project_id, path)
    )`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS file_last_commits`);
  }
}
