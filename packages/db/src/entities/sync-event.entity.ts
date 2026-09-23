import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { SyncEventKind, SyncEventStatus } from '@kb/shared';

@Entity('sync_events')
@Index('ix_sync_events_project', ['projectId', 'id'])
export class SyncEventEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int', nullable: true }) projectId!: number | null;
  @Column({ type: 'varchar', length: 16 }) kind!: SyncEventKind;   // svn | index | cred
  @Column({ type: 'varchar', length: 16 }) status!: SyncEventStatus; // ok | error | info
  @Column({ type: 'jsonb', nullable: true }) detail!: Record<string, unknown> | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
