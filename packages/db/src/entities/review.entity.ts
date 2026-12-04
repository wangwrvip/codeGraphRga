import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { AiBatchSummary, AiState, ReviewStatus } from '@kb/shared';

/** 一笔提交对应的评审批次：(project_id, revision) 唯一。decided_by 无外键，保留历史判定人。 */
@Entity('reviews')
@Index('ux_reviews_project_revision', ['projectId', 'revision'], { unique: true })
@Index('ix_reviews_status', ['status', 'id'])
@Index('ux_reviews_share_token_hash', ['shareTokenHash'], {
  unique: true,
  where: '"share_token_hash" IS NOT NULL',
})
export class ReviewEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'int' }) revision!: number;
  @Column({ type: 'varchar', length: 16, default: 'pending' }) status!: ReviewStatus;
  @Column({ name: 'assignee_ids', type: 'int', array: true }) assigneeIds!: number[];
  @Column({ name: 'default_reviewer_ids', type: 'int', array: true, nullable: true }) defaultReviewerIds!: number[] | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true }) decidedAt!: Date | null;
  @Column({ name: 'decided_by', type: 'int', nullable: true }) decidedBy!: number | null;
  @Column({ name: 'ai_state', type: 'varchar', length: 16, default: 'pending' }) aiState!: AiState;
  @Column({ name: 'ai_engine', type: 'varchar', length: 32, nullable: true }) aiEngine!: string | null;
  @Column({ name: 'ai_error', type: 'text', nullable: true }) aiError!: string | null;
  /** 分批评审的批次摘要快照（design §5.2）；单次路径与小提交恒 NULL，旧行天然 NULL */
  @Column({ name: 'ai_batch', type: 'jsonb', nullable: true }) aiBatch!: AiBatchSummary | null;
  /** 结果邮件分享 token 的 sha256；明文不落库。NULL = 无分享链接（review-share-token）。
   *  `select: false`：实体响应（如 POST transition 回显 ReviewEntity）不带该列；
   *  校验/写入都是 raw SQL，不依赖实体读取。 */
  @Column({ name: 'share_token_hash', type: 'text', nullable: true, select: false })
  shareTokenHash!: string | null;
  @Column({ name: 'share_token_created_at', type: 'timestamptz', nullable: true })
  shareTokenCreatedAt!: Date | null;
}
