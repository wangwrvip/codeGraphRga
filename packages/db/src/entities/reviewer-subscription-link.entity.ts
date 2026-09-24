import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 订阅「系统代建」映射：subscriptions 行本身不动，映射记该空 pattern 订阅是否设置面 INSERT */
@Entity('reviewer_subscription_links')
@Index('ux_reviewer_sub_links_project_user', ['projectId', 'userId'], { unique: true })
export class ReviewerSubscriptionLinkEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ name: 'project_id' })
  projectId!: number;

  @Column({ name: 'user_id' })
  userId!: number;

  @Column({ type: 'varchar', length: 8 })
  source!: 'list' | 'route';

  /** true=订阅行由设置面 INSERT（移出时可删）；false=用户自建（永不误删） */
  @Column({ name: 'owns_subscription', type: 'boolean', default: true })
  ownsSubscription!: boolean;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
