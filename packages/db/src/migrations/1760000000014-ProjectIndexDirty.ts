import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 增量索引同步（codegraph sync）的遗留标记。
 *
 * 同步轮在 `svn update` 显示有变更时置 true，sync 成功后置 false；sync 失败则保持 true，
 * 由下一轮补做（不管那一轮 svn 有没有新变更）。additive、NOT NULL、带默认值，存量行全 false
 * = 索引不欠同步。
 */
export class ProjectIndexDirty1760000000014 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects ADD COLUMN index_dirty BOOLEAN NOT NULL DEFAULT false`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects DROP COLUMN IF EXISTS index_dirty`);
  }
}
