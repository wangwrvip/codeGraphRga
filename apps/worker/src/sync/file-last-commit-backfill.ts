import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import { logWarn } from '@kb/shared';
import { writeAudit } from './audit';
import { collectIndexPaths, upsertFileLastCommits } from './file-last-commit';

export interface RepositoryRootResolver {
  repositoryRootOf(project: ProjectEntity): Promise<string | undefined>;
}

const GAP_SQL = `SELECT p.id
FROM projects p
JOIN (SELECT project_id, max(revision) AS max_rev FROM commits GROUP BY project_id) c
  ON c.project_id = p.id
LEFT JOIN (SELECT project_id, max(revision) AS max_rev FROM file_last_commits GROUP BY project_id) f
  ON f.project_id = p.id
WHERE f.max_rev IS NULL OR f.max_rev < c.max_rev`;

/**
 * 启动期一次性回填：只扫 commits 缓存，不遍历 SVN 历史。
 * 每个欠回填项目做一次 svn info 取 Repository Root（失败则回退既有归一）；
 * 按 commits.id 升序 1000/批，重复执行由单调 upsert 保证幂等。
 */
export async function runFileLastCommitBackfill(
  ds: DataSource,
  resolver: RepositoryRootResolver,
): Promise<void> {
  const gaps: Array<{ id: number }> = await ds.query(GAP_SQL);
  const repo = ds.getRepository(ProjectEntity);

  for (const gap of gaps) {
    let project: ProjectEntity;
    try {
      project = await repo.findOneByOrFail({ id: gap.id });
    } catch {
      continue;
    }

    let repositoryRoot: string | undefined;
    try {
      repositoryRoot = await resolver.repositoryRootOf(project);
    } catch (e) {
      logWarn('worker', `项目 ${project.id} 回填取 Repository Root 失败，回退项目相对归一：${String(e).slice(0, 300)}`);
    }
    const ctx = { svnUrl: project.svnUrl, repositoryRoot };

    let cursor = 0;
    let scanned = 0;
    let written = 0;
    try {
      for (;;) {
        const batch: Array<{ id: number; revision: number; changed_files: string[] | null }> = await ds.query(
          `SELECT id, revision, changed_files
           FROM commits
           WHERE project_id = $1 AND id > $2
           ORDER BY id
           LIMIT 1000`,
          [project.id, cursor],
        );
        if (batch.length === 0) break;
        for (const commit of batch) {
          const paths = collectIndexPaths(ctx, commit.changed_files ?? []);
          await upsertFileLastCommits(ds, project.id, commit.revision, paths);
          scanned += 1;
          written += paths.length;
        }
        cursor = batch[batch.length - 1].id;
      }
      await writeAudit(ds, project.id, 'svn', 'info', {
        phase: 'file-revisions-backfill', scanned, written,
      });
    } catch (e) {
      try {
        await writeAudit(ds, project.id, 'svn', 'error', {
          phase: 'file-revisions-backfill', message: String(e).slice(0, 300),
        });
      } catch {
        /* 审计失败不覆盖原始异常 */
      }
      logWarn('worker', `项目 ${project.id} 最后提交索引回填失败（下次启动重试）：${String(e).slice(0, 300)}`);
    }
  }
}
