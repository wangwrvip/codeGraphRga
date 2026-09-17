import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('commits')
@Index('ux_commits_project_rev', ['projectId', 'revision'], { unique: true })
export class CommitEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'int' }) revision!: number;
  @Column({ type: 'varchar', length: 128 }) author!: string;
  @Column({ name: 'commit_date', type: 'timestamptz' }) commitDate!: Date;
  @Column({ type: 'text' }) message!: string;
  @Column({ name: 'changed_files', type: 'jsonb' }) changedFiles!: string[];
  @Column({ type: 'jsonb', nullable: true }) impact!: Record<string, unknown> | null; // change 4 填充
}
