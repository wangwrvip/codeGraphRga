import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * review-delegation：评审转派记录表（design 见 docs/comet/changes/review-delegation）。
 * 一行 = 一次「当前评审人把评审替换成另一人」的转派；`from_user_id` 恒是转派发起人、
 * `to_user_id` 恒是被转派人。无行 = 该评审从未转派过，沿用项目级可见。
 *
 * 为什么是独立表而不是写 `sync_events`：项目时间线（`GET /projects/:id/events`）对**全体项目
 * 成员**可见，而转派后的评审只对参与人可见——把转派写进时间线等于向非参与人泄露该评审存在。
 * 可见性判定（历任转派人 ∪ 当前评审人 ∪ admin）全部由本表 + `reviews.assignee_ids` 推出。
 *
 * FK：`review_id` CASCADE（评审删除时记录一并清理）；`users` 不级联（删号时保留转派事实，
 * 与 `review_verdicts` 同口径）。CHECK 保证同一行 from ≠ to（服务层已拒绝「转派给自己」，
 * 这里是底线）。回滚 DROP TABLE：代码回滚后可见性回到项目级，表保留亦无害。
 */
export class ReviewDelegation1760000000020 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE review_delegations (
        id           BIGSERIAL PRIMARY KEY,
        review_id    INT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
        from_user_id INT NOT NULL REFERENCES users(id),
        to_user_id   INT NOT NULL REFERENCES users(id),
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT ck_review_delegations_distinct_users CHECK (from_user_id <> to_user_id)
      )`);
    // 可见性判定按 review_id 反查（列表/详情/历史页每笔评审一次 EXISTS），参与人反查走复合索引
    await q.query(`CREATE INDEX ix_review_delegations_review ON review_delegations(review_id)`);
    await q.query(`CREATE INDEX ix_review_delegations_users ON review_delegations(from_user_id, to_user_id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE review_delegations`);
  }
}
