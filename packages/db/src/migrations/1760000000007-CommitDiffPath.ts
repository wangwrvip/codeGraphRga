import { MigrationInterface, QueryRunner } from 'typeorm';

/** commit_diffs 加子路径维度：单文件/子目录历史的「查看 diff」改为**只对该子树**做
 *  svn diff（svn diff -r from:to <svnUrl>/<path> 原生支持），大修订（如 fgv100 r3958
 *  9449 文件）下整修订拉取必超时，子树拉取秒级。
 *  path 空串 = 整修订（既有行的 DEFAULT 自动满足，逐字兼容）；非空 = 项目相对子路径
 *  （文件或目录）。唯一约束扩为 (project_id, kind, from_rev, to_rev, path)：
 *  同一子路径的单飞行合并语义与整修订一致，且不同子路径互不覆盖。 */
export class CommitDiffPath1760000000007 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE commit_diffs ADD COLUMN path VARCHAR(512) NOT NULL DEFAULT ''`);
    await q.query(`ALTER TABLE commit_diffs DROP CONSTRAINT ux_commit_diffs`);
    await q.query(
      `ALTER TABLE commit_diffs ADD CONSTRAINT ux_commit_diffs UNIQUE (project_id, kind, from_rev, to_rev, path)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    // 回退前需手工清掉子路径行（同键位下与整修订行冲突），这里只还原结构
    await q.query(`DELETE FROM commit_diffs WHERE path <> ''`);
    await q.query(`ALTER TABLE commit_diffs DROP CONSTRAINT ux_commit_diffs`);
    await q.query(`ALTER TABLE commit_diffs DROP COLUMN path`);
    await q.query(
      `ALTER TABLE commit_diffs ADD CONSTRAINT ux_commit_diffs UNIQUE (project_id, kind, from_rev, to_rev)`,
    );
  }
}
