import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** 定制台账条目：三元组 (project_id, custom_id, models, custom_date) 唯一——同号可多行。
 *  service 走原生 SQL（同 review_routes），entity 是元数据登记（synchronize 逃生门与 repository 化锚点）。 */
@Entity('customizations')
@Index('ux_customizations_entry', ['projectId', 'customId', 'models', 'customDate'], { unique: true })
@Index('ix_customizations_project_status', ['projectId', 'status'])
export class CustomizationEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ name: 'custom_id', type: 'varchar', length: 64 }) customId!: string;
  @Column({ type: 'text', array: true }) models!: string[];
  @Column({ name: 'custom_date', type: 'date' }) customDate!: string;
  @Column({ type: 'varchar', length: 2000, nullable: true }) summary!: string | null;
  @Column({ type: 'varchar', length: 64, nullable: true }) category!: string | null;
  @Column({ type: 'varchar', length: 128, nullable: true }) customer!: string | null;
  @Column({ type: 'varchar', length: 16, default: 'in_progress' }) status!: string;
  @Column({ name: 'release_confirm_by', type: 'varchar', length: 64, nullable: true }) releaseConfirmBy!: string | null;
  @Column({ name: 'release_publish_by', type: 'varchar', length: 64, nullable: true }) releasePublishBy!: string | null;
  @Column({ name: 'release_firmware', type: 'varchar', length: 128, nullable: true }) releaseFirmware!: string | null;
  @Column({ name: 'release_date', type: 'date', nullable: true }) releaseDate!: string | null;
  @Column({ name: 'doc_links', type: 'jsonb', default: '[]' })
  docLinks!: Array<{ ref: string; note: string | null }>;
  // —— customization-entry：创建者（全局面 /customizations 写入）；NULL=项目侧维护（存量或项目侧新建）。
  //     删号不掉条目（ON DELETE SET NULL，条目降级为项目侧维护）。
  @Column({ name: 'created_by', type: 'int', nullable: true }) createdBy!: number | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}
