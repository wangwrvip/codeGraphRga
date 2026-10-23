import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 定制条目人工关联的 svn 修订。不 FK 到 commits（同步管道派生缓存）：
 *  写入时校验 (project_id, revision) 已同步，读取时 LEFT JOIN commits 补 author/date/message。 */
@Entity('customization_revisions')
@Index('ux_customization_revisions_custom_rev', ['customizationId', 'revision'], { unique: true })
@Index('ix_customization_revisions_project_rev', ['projectId', 'revision'])
export class CustomizationRevisionEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'customization_id', type: 'int' }) customizationId!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'int' }) revision!: number;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
