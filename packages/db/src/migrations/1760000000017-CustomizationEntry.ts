import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 定制录入员（customization-entry）：
 *  - projects.models：管理员登记的设备型号清单（空数组 = 未登记，该项目型号不出现在录入页下拉）；
 *  - customizations.created_by：全局面（/customizations）创建时写入的录入员 id；NULL = 项目侧维护的
 *    存量或项目侧新建条目（两套写面正交：全局面只碰自己的，项目面碰全部）。
 *    ON DELETE SET NULL：删号不掉条目，条目降级为项目侧维护（design §2）。 */
export class CustomizationEntry1760000000017 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects ADD COLUMN models TEXT[] NOT NULL DEFAULT '{}'`);
    await q.query(`ALTER TABLE customizations ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE customizations DROP COLUMN IF EXISTS created_by`);
    await q.query(`ALTER TABLE projects DROP COLUMN IF EXISTS models`);
  }
}
