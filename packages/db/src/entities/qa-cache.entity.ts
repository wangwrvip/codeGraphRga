import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';
import type { QaCitation } from '@kb/shared';

/** QA 问答缓存：key 为「问题 + 历史指纹」的 sha256 摘要，命中则免 LLM 直接回放答案。 */
@Entity('qa_cache')
@Index('ix_qa_cache_project_created', ['projectId', 'createdAt'])
export class QaCacheEntity {
  @PrimaryColumn({ type: 'char', length: 64 }) key!: string;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'text' }) question!: string;
  @Column({ name: 'history_fingerprint', type: 'char', length: 64 }) historyFingerprint!: string;
  @Column({ type: 'text' }) answer!: string;
  @Column({ type: 'jsonb', nullable: true }) citations!: QaCitation[] | null;
  @Column({ name: 'max_rev', type: 'int', nullable: true }) maxRev!: number | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
