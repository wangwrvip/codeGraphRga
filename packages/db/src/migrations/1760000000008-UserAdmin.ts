import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * admin-user-management：管理员账号生命周期管理。
 * 1. users.disabled：停用位。旧行默认 false = 现状语义（代码先于数据兼容，无需回填）。
 * 2. sync_events.project_id 放宽为可空：平台级审计（kind='user-admin' 的账号管理事件）
 *    没有项目归属；FK 保留（有值时仍必须指向真行）。项目时间线按 project_id 过滤，
 *    NULL 行天然不出现在任何项目视图——正是平台级事件的正确归宿。
 */
export class UserAdmin1760000000008 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN disabled BOOLEAN NOT NULL DEFAULT false`);
    await q.query(`ALTER TABLE sync_events ALTER COLUMN project_id DROP NOT NULL`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // 回滚前置（人工处置，见设计文档 §2）：先把 NULL 行 UPDATE 回某个项目或删除，否则 SET NOT NULL 失败
    await q.query(`ALTER TABLE sync_events ALTER COLUMN project_id SET NOT NULL`);
    await q.query(`ALTER TABLE users DROP COLUMN IF EXISTS disabled`);
  }
}
