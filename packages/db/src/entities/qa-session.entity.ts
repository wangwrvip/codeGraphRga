import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** QA 会话：一个用户在一个项目下的连续问答上下文。 */
@Entity('qa_sessions')
export class QaSessionEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'varchar', length: 120 }) title!: string;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}
