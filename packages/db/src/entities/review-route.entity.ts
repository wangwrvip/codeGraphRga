import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 评审人路由规则：按变更路径 pattern 匹配评审人，priority 越小越优先。 */
@Entity('review_routes')
@Index('ix_review_routes_project_priority', ['projectId', 'priority', 'id'])
export class ReviewRouteEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'varchar', length: 512 }) pattern!: string;
  @Column({ name: 'reviewer_ids', type: 'int', array: true }) reviewerIds!: number[];
  @Column({ type: 'int', default: 100 }) priority!: number;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
