import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * review-share-token：评审结果邮件里「免登录只读查看评审页」的分享凭据。
 *
 * 两列都加在 `reviews` 上（一笔评审至多一个有效 token，1:1 关系不值得独立表）：
 * - `share_token_hash`：`sha256(token)` 十六进制，**明文不落库**；NULL = 没有分享链接；
 * - `share_token_created_at`：生成时间，仅用于追溯。
 *
 * token 永久有效（用户已确认），失效只有两种方式：重新生成覆盖 hash，或评审行被删除。
 * 校验按 hash 等值查询，因此对非 NULL 的 hash 建部分唯一索引（NULL 行不参与，存量评审零影响）。
 * 回滚 = 删索引 + 删两列：代码回滚后分享链接自然失效，不影响评审数据。
 */
export class ReviewShareToken1760000000021 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE reviews ADD COLUMN share_token_hash TEXT`);
    await q.query(`ALTER TABLE reviews ADD COLUMN share_token_created_at TIMESTAMPTZ`);
    await q.query(
      `CREATE UNIQUE INDEX ux_reviews_share_token_hash ON reviews(share_token_hash)
        WHERE share_token_hash IS NOT NULL`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS ux_reviews_share_token_hash`);
    await q.query(`ALTER TABLE reviews DROP COLUMN IF EXISTS share_token_created_at`);
    await q.query(`ALTER TABLE reviews DROP COLUMN IF EXISTS share_token_hash`);
  }
}
