import { Column, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { DiffFile } from '@kb/shared';

/** 历史页「查看 diff / 对比」的按需落库：一个 (project, kind, from, to) 一行。
 *  背景：api 容器对弱证书 SVN 必败 E230001，实时 diff 只能由宿主 worker 拉（commit-diff 队列），
 *  api 只读本表；未命中入队并回 202，前端轮询。kind='rev' = 单提交（from=rev-1）；
 *  kind='range' = 任意两版 compare。status='error' 行带冷却窗（shared 常量），窗口外重新入队。
 *  files 与 shared/diff.ts 的 DiffFile[] 同形（含项目相对 path），无评审侧的截断语义。 */
@Entity('commit_diffs')
@Index('ux_commit_diffs', ['projectId', 'kind', 'fromRev', 'toRev'], { unique: true })
export class CommitDiffEntity {
  @PrimaryGeneratedColumn() id!: number;
  @Column({ name: 'project_id', type: 'int' }) projectId!: number;
  @Column({ type: 'varchar', length: 8 }) kind!: 'rev' | 'range';
  @Column({ name: 'from_rev', type: 'int' }) fromRev!: number;
  @Column({ name: 'to_rev', type: 'int' }) toRev!: number;
  @Column({ type: 'jsonb' }) files!: DiffFile[];
  @Column({ type: 'varchar', length: 8, default: 'ok' }) status!: 'ok' | 'error';
  @Column({ name: 'error_text', type: 'text', nullable: true }) errorText!: string | null;
  @UpdateDateColumn({ name: 'fetched_at' }) fetchedAt!: Date;
}
