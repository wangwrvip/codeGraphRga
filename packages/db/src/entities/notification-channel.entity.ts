import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { ChannelKind } from '@kb/shared';

/** 项目级通知渠道（企业微信 / 钉钉 / 邮件）。config_* 为 AES-256-GCM 密文三元组（base64）。 */
@Entity('notification_channels')
@Index('ux_notification_channels_project_kind', ['projectId', 'kind'], { unique: true })
export class NotificationChannelEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'varchar', length: 16 }) kind!: ChannelKind;
  @Column({ name: 'config_enc', type: 'text' }) configEnc!: string;
  @Column({ name: 'config_iv', type: 'varchar', length: 24 }) configIv!: string;
  @Column({ name: 'config_tag', type: 'varchar', length: 32 }) configTag!: string;
  @Column({ name: 'masked_hint', type: 'varchar', length: 200 }) maskedHint!: string;   // 回显用掩码，不含明文
  @Column({ type: 'boolean', default: true }) enabled!: boolean;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}
