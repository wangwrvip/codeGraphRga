import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { DiffHunk } from '@kb/shared';

/** 评审变更文件：一笔评审 × 一个文件一行，(review_id, path) 唯一。
 *  hunks 与 shared/diff.ts 的 DiffHunk[] 同形（JSONB）；path 是项目相对口径。
 *  is_truncated=单文件超预算截尾（±N 计数仍全量）；skipped=超单评审总预算只存元数据。 */
@Entity('review_files')
@Index('ux_review_files_review_path', ['reviewId', 'path'], { unique: true })
@Index('ix_review_files_review', ['reviewId', 'id'])
export class ReviewFileEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'review_id', type: 'int' }) reviewId!: number;
  @Column({ type: 'varchar', length: 512 }) path!: string;
  @Column({ type: 'int', default: 0 }) additions!: number;
  @Column({ type: 'int', default: 0 }) deletions!: number;
  @Column({ name: 'is_binary', type: 'boolean', default: false }) isBinary!: boolean;
  @Column({ name: 'is_truncated', type: 'boolean', default: false }) isTruncated!: boolean;
  @Column({ type: 'boolean', default: false }) skipped!: boolean;
  @Column({ type: 'jsonb' }) hunks!: DiffHunk[];
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
