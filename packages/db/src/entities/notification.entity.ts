import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import type { NotificationResendEmailPayload, NotifyLevel } from '@kb/shared';

/** 站内通知。project_id 为 NULL 表示与具体项目无关（项目删除时 SET NULL 保留通知）。 */
@Entity('notifications')
@Index('ix_notifications_user_created', ['userId', 'id'])
export class NotificationEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @Column({ name: 'project_id', type: 'int', nullable: true }) projectId!: number | null;
  @Column({ type: 'varchar', length: 200 }) title!: string;
  @Column({ type: 'text' }) body!: string;
  @Column({ type: 'varchar', length: 512, nullable: true }) link!: string | null;
  @Column({ type: 'varchar', length: 16, default: 'info' }) level!: NotifyLevel;
  @Column({ name: 'read_at', type: 'timestamptz', nullable: true }) readAt!: Date | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  /** 评审报告邮件失败兜底的重发载荷；只在服务端使用，默认不读出实体（避免 API 回显 token） */
  @Column({ name: 'resend_payload', type: 'jsonb', nullable: true, select: false })
  resendPayload!: NotificationResendEmailPayload | null;
}
