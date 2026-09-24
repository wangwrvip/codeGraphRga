import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ReviewerConsensus1760000000010 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE review_verdicts (
  id         SERIAL PRIMARY KEY,
  review_id  INT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  user_id    INT NOT NULL REFERENCES users(id),
  verdict    VARCHAR(16) NOT NULL CHECK (verdict IN ('approved','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_review_verdicts_review_user UNIQUE (review_id, user_id)
)`,
    );
    await queryRunner.query(`CREATE INDEX ix_review_verdicts_review ON review_verdicts(review_id)`);
    await queryRunner.query(
      `CREATE TABLE reviewer_subscription_links (
  id            SERIAL PRIMARY KEY,
  project_id    INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id       INT NOT NULL REFERENCES users(id),
  source        VARCHAR(8) NOT NULL CHECK (source IN ('list','route')),
  owns_subscription BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ux_reviewer_sub_links_project_user UNIQUE (project_id, user_id)
)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE reviewer_subscription_links`);
    await queryRunner.query(`DROP TABLE review_verdicts`);
  }
}
