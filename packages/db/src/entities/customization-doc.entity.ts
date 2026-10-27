import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 定制文档平台上传件（customization-docs）：表只存元数据，文件在 uploads 根（doc-storage.service）。
 *  service 走原生 SQL（同 customizations），entity 是元数据登记（synchronize 逃生门与 repository 化锚点）。
 *  size_bytes 是 BIGINT：TypeORM/pg 惯例映射 string，service 读侧 Number() 归一。 */
@Entity('customization_docs')
@Index('ux_customization_docs_storage_key', ['storageKey'], { unique: true })
export class CustomizationDocEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'customization_id', type: 'int' }) customizationId!: number;
  @Column({ type: 'varchar', length: 255 }) filename!: string;
  @Column({ name: 'storage_key', type: 'varchar', length: 512, unique: true }) storageKey!: string;
  @Column({ name: 'size_bytes', type: 'bigint' }) sizeBytes!: string;
  @Column({ name: 'content_type', type: 'varchar', length: 128, nullable: true }) contentType!: string | null;
  @Column({ type: 'varchar', length: 64 }) sha256!: string;
  @Column({ name: 'uploaded_by', type: 'int', nullable: true }) uploadedBy!: number | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
