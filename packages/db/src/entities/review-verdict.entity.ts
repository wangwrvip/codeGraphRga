import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('review_verdicts')
@Index('ux_review_verdicts_review_user', ['reviewId', 'userId'], { unique: true })
@Index('ix_review_verdicts_review', ['reviewId'])
export class ReviewVerdictEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'review_id' })
  reviewId!: number;

  @Column({ name: 'user_id' })
  userId!: number;

  /** 个人结论（CHECK IN ('approved','rejected') 由 migration 保证） */
  @Column({ type: 'varchar', length: 16 })
  verdict!: 'approved' | 'rejected';

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
