import type { MigrationInterface, QueryRunner } from 'typeorm';

/** project-disable：projects 追加 disabled_at timestamptz（停用时刻；NULL = 启用中）。
 *  additive nullable：存量行全 NULL ⇒ 语义天然是「全部启用中」，升级零行为变化；
 *  不加索引（disabled_at 只做非空判定，projects 行数小）；无回填。
 *  down 为纯逆操作：DROP COLUMN IF EXISTS。
 *  ⚠ 部署侧 load 新镜像后必须重跑 migrate（design §8），否则 PATCH 停用报「列不存在」。 */
export class ProjectDisable1760000000013 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects ADD COLUMN disabled_at TIMESTAMPTZ`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects DROP COLUMN IF EXISTS disabled_at`);
  }
}
