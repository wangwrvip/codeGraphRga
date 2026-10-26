import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { AiEngine } from '@kb/shared';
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

  // AES-256-GCM 密文三元组（base64）：凭据 blob，mTLS 起收敛全部 5 字段
  // {username,password,caPem,clientCertP12Base64,clientCertPassword}；匿名项目三列均为 NULL
  @Column({ name: 'cred_enc', type: 'text', nullable: true }) credEnc!: string | null;
  @Column({ name: 'cred_iv', type: 'varchar', length: 24, nullable: true }) credIv!: string | null;
  @Column({ name: 'cred_tag', type: 'varchar', length: 32, nullable: true }) credTag!: string | null;
  @Column({ name: 'cred_username_masked', type: 'varchar', length: 80, nullable: true }) credUsernameMasked!: string | null;

  @Column({ name: 'has_cert', type: 'boolean', default: false }) hasCert!: boolean;
  @Column({ name: 'cert_enc', type: 'text', nullable: true }) certEnc!: string | null;
  @Column({ name: 'cert_iv', type: 'varchar', length: 24, nullable: true }) certIv!: string | null;
  @Column({ name: 'cert_tag', type: 'varchar', length: 32, nullable: true }) certTag!: string | null;
  // mTLS（svn-mtls-cred）：has_cert 语义=已配 CA 信任链（caPem）；本列=已配客户端证书 p12。
  // 两列只是「回显用的布尔」——mTLS 起凭据材料（含 p12 与其密码）全部收敛进上面的 cred_* 单三元组
  // blob（结构 {username,password,caPem,clientCertP12Base64,clientCertPassword}），
  // cert_* 三元组保留给旧数据兼容读（2026-09 实查库中无存量，纯防御），新写入不再使用。
  @Column({ name: 'has_client_cert', type: 'boolean', default: false }) hasClientCert!: boolean;

  @Column({ name: 'last_synced_rev', type: 'int', nullable: true }) lastSyncedRev!: number | null;
  @Column({ type: 'varchar', length: 16, default: 'creating' }) status!: ProjectStatus;
  @Column({ name: 'index_status', type: 'varchar', length: 16, default: 'pending' }) indexStatus!: IndexStatus;
  // svn 更新带回过变更、而增量同步（codegraph sync）尚未成功时置位。与 index_status 正交：
  // index_status 表达「索引是否可用」，本列表达「索引是否落后于工作副本」。sync 失败时保持
  // ready + dirty（不回退 error，否则会触发 status 探针 → 60s 超时 → 全量重建的连锁）。
  @Column({ name: 'index_dirty', type: 'boolean', default: false }) indexDirty!: boolean;
  @Column({ name: 'error_msg', type: 'text', nullable: true }) errorMsg!: string | null;

  // —— svn-commit-notify-review：提交监听 / 通知 / 评审 / AI 初审配置 ——
  @Column({ name: 'watch_interval_sec', type: 'int', nullable: true }) watchIntervalSec!: number | null;

  // —— project-disable：停用时刻（NULL = 启用中）。与 status 正交：status 归同步管道独占写，
  //     本列只表达「不再维护」。用时间戳而非布尔列 —— 同时给出「是否停用」（非空判定）与「何时停用」。
  @Column({ name: 'disabled_at', type: 'timestamptz', nullable: true }) disabledAt!: Date | null;
  // —— customization-entry：登记的设备型号清单；空数组=未登记（该项目型号不出现在录入页下拉）。
  //     登记入口只有「型号配置」页（/customization-models，admin-only），项目详情卡不放型号段。
  @Column({ type: 'text', array: true, default: '{}' }) models!: string[];
  // Webhook 令牌密文三元组（AES-256-GCM base64），掩码列供回显
  @Column({ name: 'hook_token_enc', type: 'text', nullable: true }) hookTokenEnc!: string | null;
  @Column({ name: 'hook_token_iv', type: 'varchar', length: 24, nullable: true }) hookTokenIv!: string | null;
  @Column({ name: 'hook_token_tag', type: 'varchar', length: 32, nullable: true }) hookTokenTag!: string | null;
  @Column({ name: 'hook_token_masked', type: 'varchar', length: 80, nullable: true }) hookTokenMasked!: string | null;
  @Column({ name: 'quiet_hours', type: 'jsonb', nullable: true }) quietHours!: { from: string; to: string; tz: string } | null;
  @Column({ name: 'auto_review', type: 'boolean', default: false }) autoReview!: boolean;
  @Column({ name: 'default_reviewer_ids', type: 'int', array: true, nullable: true }) defaultReviewerIds!: number[] | null;
  @Column({ name: 'review_timeout_hours', type: 'int', nullable: true }) reviewTimeoutHours!: number | null;
  @Column({ name: 'review_escalate_hours', type: 'int', nullable: true }) reviewEscalateHours!: number | null;
  @Column({ name: 'ai_review_enabled', type: 'boolean', default: false }) aiReviewEnabled!: boolean;
  @Column({ name: 'ai_engine', type: 'varchar', length: 32, default: 'llm-rag' }) aiEngine!: AiEngine;
  @Column({ name: 'llm_summary_enabled', type: 'boolean', default: false }) llmSummaryEnabled!: boolean;

  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}
