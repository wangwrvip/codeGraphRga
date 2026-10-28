import type { MigrationInterface, QueryRunner } from 'typeorm';

/** 定制台账 doc_links 形态移除（remove-customization-doclinks，2026-10-28 产品决策）：
 *  仓库路径/外链文档关联（doc_links jsonb）彻底下线，平台上传件（customization_docs）成为唯一文档形态。
 *
 *  up = DROP COLUMN：存量 doc_links 数据随列一并清空——这是**产品决策的不可逆清空**，非迁移缺陷。
 *  down 仅恢复**列形状**（jsonb NOT NULL DEFAULT '[]'），**不恢复存量数据**：回滚后全部条目 doc_links 为空数组。
 */
export class DropCustomizationDocLinks1760000000019 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE customizations DROP COLUMN doc_links`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // 只还原 schema；已清空的存量数据不恢复（见类注释）
    await q.query(`ALTER TABLE customizations ADD COLUMN doc_links jsonb NOT NULL DEFAULT '[]'`);
  }
}
