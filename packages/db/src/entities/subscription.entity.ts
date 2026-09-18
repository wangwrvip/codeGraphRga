import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 用户对某项目（可选某路径前缀）变更的订阅。path_pattern 为空串表示订阅整个项目。 */
@Entity('subscriptions')
@Index('ux_subscriptions_user_project_pattern', ['userId', 'projectId', 'pathPattern'], { unique: true })
@Index('ix_subscriptions_project', ['projectId'])
export class SubscriptionEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ name: 'path_pattern', type: 'varchar', length: 512, default: '' }) pathPattern!: string;   // '' = 整个项目
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
