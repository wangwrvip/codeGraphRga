import type { MigrationInterface, QueryRunner } from 'typeorm';

/** ai-review-batching：reviews 追加 ai_batch jsonb（分批评审的批次摘要快照，design §5.2）。
 *  additive nullable：存量行全 NULL，web 判空不渲染提示条；ai_state 的 'partial' 值
 *  是 varchar 裸列新写入，无 CHECK/enum 需要变更。
 *  ⚠ 这是本 change 唯一迁移：部署侧 load 新镜像后必须重跑 migrate（design §11.1），
 *  否则 worker 写 ai_batch 报列不存在。 */
export class AiReviewBatch1760000000012 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE reviews ADD COLUMN ai_batch JSONB`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE reviews DROP COLUMN IF EXISTS ai_batch`);
  }
}
