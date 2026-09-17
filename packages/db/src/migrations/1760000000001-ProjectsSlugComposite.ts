import { MigrationInterface, QueryRunner } from 'typeorm';

/** M-8：项目 slug 唯一性改为 (product_id, slug) 复合——与 products/<产品>/<项目>/ 目录语义一致，
 *  允许不同产品下的同名项目。 */
export class ProjectsSlugComposite1760000000001 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_slug_key`);
    await q.query(`ALTER TABLE projects ADD CONSTRAINT ux_projects_product_slug UNIQUE (product_id, slug)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects DROP CONSTRAINT IF EXISTS ux_projects_product_slug`);
    await q.query(`ALTER TABLE projects ADD CONSTRAINT projects_slug_key UNIQUE (slug)`);
  }
}
