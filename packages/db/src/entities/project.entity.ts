import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { IndexStatus, ProjectStatus } from '@kb/shared';
import { ProductEntity } from './product.entity';

@Entity('projects')
@Index('ux_projects_product_slug', ['productId', 'slug'], { unique: true })
export class ProjectEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'product_id', type: 'int' }) productId!: number;
  @ManyToOne(() => ProductEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'product_id' }) product!: ProductEntity;
  @Column({ type: 'varchar', length: 64 }) slug!: string;   // 唯一性由 (product_id, slug) 复合约束保证
  @Column({ type: 'varchar', length: 128 }) name!: string;
  @Column({ name: 'svn_url', type: 'varchar', length: 512 }) svnUrl!: string;

  // AES-256-GCM 密文三元组（base64）：{username,password} blob；匿名项目三列均为 NULL
  @Column({ name: 'cred_enc', type: 'text', nullable: true }) credEnc!: string | null;
  @Column({ name: 'cred_iv', type: 'varchar', length: 24, nullable: true }) credIv!: string | null;
  @Column({ name: 'cred_tag', type: 'varchar', length: 32, nullable: true }) credTag!: string | null;
  @Column({ name: 'cred_username_masked', type: 'varchar', length: 80, nullable: true }) credUsernameMasked!: string | null;

  @Column({ name: 'has_cert', type: 'boolean', default: false }) hasCert!: boolean;
  @Column({ name: 'cert_enc', type: 'text', nullable: true }) certEnc!: string | null;
  @Column({ name: 'cert_iv', type: 'varchar', length: 24, nullable: true }) certIv!: string | null;
  @Column({ name: 'cert_tag', type: 'varchar', length: 32, nullable: true }) certTag!: string | null;

  @Column({ name: 'last_synced_rev', type: 'int', nullable: true }) lastSyncedRev!: number | null;
  @Column({ type: 'varchar', length: 16, default: 'creating' }) status!: ProjectStatus;
  @Column({ name: 'index_status', type: 'varchar', length: 16, default: 'pending' }) indexStatus!: IndexStatus;
  @Column({ name: 'error_msg', type: 'text', nullable: true }) errorMsg!: string | null;

  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}
