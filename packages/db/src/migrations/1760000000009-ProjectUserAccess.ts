import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * group-project-access：项目级用户访问白名单表（design §3.1）。
 * 一行 = 该用户可访问该项目；无行 = 仅 admin 可见（默认封闭 ⇒ 存量收紧天然成立，零回填）。
 * UNIQUE(project_id, user_id) 防重复；外键 CASCADE：项目/用户删除时名单行自动清理，无悬挂。
 * 回滚 DROP TABLE（代码回滚即恢复全量可见，表保留亦无害——design §7）。
 */
export class ProjectUserAccess1760000000009 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE project_user_access (
        id BIGSERIAL PRIMARY KEY,
        project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (project_id, user_id)
      )`);
    await q.query(`CREATE INDEX idx_project_user_access_user ON project_user_access(user_id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE project_user_access`);
  }
}
