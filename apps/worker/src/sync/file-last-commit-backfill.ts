import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import { logWarn } from '@kb/shared';
import { writeAudit } from './audit';
import { collectIndexPaths, collectWorkingCopyPaths, upsertFileLastCommits } from './file-last-commit';

export interface RepositoryRootResolver {
  repositoryRootOf(project: ProjectEntity): Promise<string | undefined>;
  /** 回填用：项目工作副本路径（`products/<产品>/<项目>/`，即 svn_url 的检出） */
  workingCopyOf?(project: ProjectEntity): Promise<string | undefined>;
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
 *
 * `/trunk/` 回退（design 第 9.5 节）的判据是**工作副本存在性**：递归 readdir 项目工作副本
 * 收集项目相对路径集合，作为 `knownPaths` 传给 collectIndexPaths。
 *
 * 为什么不是提交史交叉验证（design 第 9.1/9.2 节）：分支创建点（fg100 是 r496）之前的
 * 纯祖先文件**从未在 branch 形态提交里出现过** → 任何以 branch 提交史为基准的交叉验证
 * 都看不见它们 → 实测索引增量 **0**（却要付 437ms SQL + 285ms JS 的查询成本）。
 *
 * 工作副本不可用（目录不存在/读不到）→ `knownPaths` 为 undefined → 回退不生效，
 * 行为安全退回旧逻辑。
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
      // `/trunk/` 回退的判据集合：项目工作副本里实际存在的相对路径（design 第 9.5 节）。
      // 工作副本不可用时为 undefined → 回退不生效 → 行为退回旧逻辑（安全降级）。
      let knownPaths: Set<string> | undefined;
      try {
        const workdir = await resolver.workingCopyOf?.(project);
        knownPaths = workdir ? collectWorkingCopyPaths(workdir) : undefined;
      } catch (e) {
        knownPaths = undefined;
        logWarn('worker', `项目 ${project.id} 回填收集工作副本路径失败，本轮不收 /trunk/ 路径：${String(e).slice(0, 300)}`);
      }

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
          const paths = collectIndexPaths(ctx, commit.changed_files ?? [], knownPaths);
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
