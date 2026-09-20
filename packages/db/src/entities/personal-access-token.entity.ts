import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** 个人访问令牌：MCP 接入鉴权用；库存 sha256 哈希（唯一），prefix 存前 8 位便于展示。 */
@Entity('personal_access_tokens')
@Index('ux_pat_token_hash', ['tokenHash'], { unique: true })
@Index('ix_pat_user', ['userId'])
export class PersonalAccessTokenEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'user_id', type: 'int' }) userId!: number;
  @Column({ type: 'varchar', length: 64 }) name!: string;
  @Column({ name: 'token_hash', type: 'char', length: 64 }) tokenHash!: string;
  @Column({ type: 'varchar', length: 12 }) prefix!: string;
  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true }) lastUsedAt!: Date | null;
  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true }) revokedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
