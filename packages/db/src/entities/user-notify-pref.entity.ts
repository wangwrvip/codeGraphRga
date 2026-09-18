import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { ChannelKind } from '@kb/shared';

/** 用户级通知偏好：每个渠道种类一条收件地址（邮箱 / webhook 等）。 */
@Entity('user_notify_prefs')
@Index('ux_user_notify_prefs_user_kind', ['userId', 'kind'], { unique: true })
export class UserNotifyPrefEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @Column({ type: 'varchar', length: 16 }) kind!: ChannelKind;
  @Column({ type: 'varchar', length: 256 }) address!: string;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}
