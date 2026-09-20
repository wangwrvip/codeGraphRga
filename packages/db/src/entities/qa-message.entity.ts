import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { QaCitation } from '@kb/shared';

/** QA 消息：会话内的单条提问或回答；citations 记录回答引用的符号定位（未引用时为 NULL）。 */
@Entity('qa_messages')
@Index('ix_qa_messages_session', ['sessionId', 'id'])
export class QaMessageEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'session_id', type: 'int' }) sessionId!: number;
  @Column({ type: 'varchar', length: 9 }) role!: 'user' | 'assistant';
  @Column({ type: 'text' }) content!: string;
  @Column({ type: 'jsonb', nullable: true }) citations!: QaCitation[] | null;
  @Column({ type: 'boolean', default: false }) cached!: boolean;
  @Column({ type: 'boolean', default: false }) degraded!: boolean;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
