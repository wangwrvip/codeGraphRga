import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { CommentSource } from '@kb/shared';

/** 评审评论。锚点为 (path, line) 必须同时给出或同时为空；AI 评论没有作者、人类评论必须有作者。 */
@Entity('review_comments')
@Index('ix_review_comments_review', ['reviewId', 'id'])
export class ReviewCommentEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'review_id', type: 'int' }) reviewId!: number;
  @Column({ type: 'varchar', length: 512, nullable: true }) path!: string | null;
  @Column({ type: 'int', nullable: true }) line!: number | null;
  @Column({ type: 'text' }) body!: string;
  @Column({ name: 'author_id', type: 'int', nullable: true }) authorId!: number | null;
  @Column({ type: 'varchar', length: 16, default: 'human' }) source!: CommentSource;
  @Column({ type: 'varchar', length: 32, nullable: true }) engine!: string | null;   // AI 评论产出引擎
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
