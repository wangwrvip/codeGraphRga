import 'reflect-metadata';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig, assertMasterKeyUsable, createCredentialCipher, logError, logInfo } from '@kb/shared';
import { createDataSource } from '@kb/db';
import { SvnClient } from '@kb/svn-client';
import { storeReviewFilesSafe, countReviewFiles, type ReviewFilesStoreResult } from './review-files.store';

/**
 * 评审变更文件的一次性回填 CLI（历史评审补 review_files 行）。
 *
 * **必须在宿主运行**（`pnpm --filter @kb/worker backfill:review-files [-- <评审id>...]`）：
 * 拉 diff 要碰 SVN 源库，api 容器（Alpine svn 1.14.5）对弱证书源库必败 E230001，
 * 宿主 svn 才可通——与 worker 常驻进程同一台机。
 *
 * - argv 为评审 id 列表；缺省 = 全部**没有** review_files 行的评审（落库失败/迁移前的旧评审）；
 * - 已有行的评审跳过不重拉（与 ensureFiles 同构的幂等闸：省一次 17MB 级 diff；
 *   确要重拉先手工 DELETE 该评审的 review_files 行）；
 * - 复用 storeReviewFilesSafe：失败降级为审计行 + logWarn，不中断其余评审；
 *   任一评审失败 ⇒ 退出码 1（操作者能看到、脚本能感知）；
 * - **不跑迁移**：`pnpm migrate` 是独立步骤，CLI 越权改 schema 不合适。
 */

interface ReviewRow { id: number; project_id: number; revision: number }

async function main(): Promise<void> {
  const raw = process.argv.slice(2);
  if (raw[0] === '--') raw.shift(); // `pnpm run -- 7 8` 会把分隔符 "--" 也透传进来
  const ids = raw.map((a) => {
    const n = Number(a);
    if (!Number.isInteger(n) || n < 1) {
      logError('review', `参数必须是评审 id（正整数），收到：${a}`);
      process.exit(2);
    }
    return n;
  });
  const cfg = loadPlatformConfig(__dirname);
  const ds = createDataSource(cfg.pg);
  await ds.initialize();

  try {
    // 与 review-worker.service 同口径：库里有密文而主密钥缺失时，早失败胜过逐评审报错
    await assertMasterKeyUsable(ds, cfg.masterKey);
    const cipher = cfg.masterKey ? createCredentialCipher(cfg.masterKey) : null;
    const deps = { ds, svn: new SvnClient(), cipher };

    const reviews: ReviewRow[] = ids.length > 0
      ? await pickByIds(ds, ids)
      : await pickAllMissing(ds);

    if (reviews.length === 0) {
      logInfo('review', ids.length > 0 ? '没有找到这些 id 的评审' : '没有缺 review_files 行的评审，无需回填');
      return;
    }
    logInfo('review', `待回填 ${reviews.length} 个评审${ids.length > 0 ? '' : '（缺省全量=无 review_files 行者）'}：${reviews.map((r) => r.id).join(', ')}`);

    let failed = 0;
    for (const r of reviews) {
      const have = await countReviewFiles(ds, r.id);
      if (have > 0) {
        logInfo('review', `评审 ${r.id}（r${r.revision}）：已有 ${have} 行，跳过`);
        continue;
      }
      const t0 = Date.now();
      const res: ReviewFilesStoreResult | null = await storeReviewFilesSafe(deps, r.project_id, r.id, r.revision);
      if (!res) {
        failed++; // 失败详情已由 storeReviewFilesSafe 打印并落审计（phase=files-store-failed）
        continue;
      }
      logInfo('review', `评审 ${r.id}（r${r.revision}）：存 ${res.stored} 文件（截断 ${res.truncated}、跳过 ${res.skipped}），耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    if (failed > 0) {
      logError('review', `回填完成，${failed} 个评审失败（详见上方告警与 sync_events 审计）`);
      process.exitCode = 1;
    } else {
      logInfo('review', '回填完成，全部成功');
    }
  } finally {
    await ds.destroy();
  }
}

/** 显式指定 id：找不到的打一行告警（让操作者一眼看到拼错的 id），其余按 id 序回填 */
async function pickByIds(ds: DataSource, ids: number[]): Promise<ReviewRow[]> {
  const rows = (await ds.query(
    `SELECT id, project_id, revision FROM reviews WHERE id = ANY($1::int[]) ORDER BY id`,
    [ids],
  )) as ReviewRow[];
  const found = new Set(rows.map((r) => r.id));
  for (const id of ids) if (!found.has(id)) logError('review', `评审 ${id} 不存在，跳过`);
  return rows;
}

/** 缺省全量：所有一行 review_files 都没有的评审（旧评审 / 当次落库失败者） */
async function pickAllMissing(ds: DataSource): Promise<ReviewRow[]> {
  return (await ds.query(
    `SELECT r.id, r.project_id, r.revision
       FROM reviews r
      WHERE NOT EXISTS (SELECT 1 FROM review_files rf WHERE rf.review_id = r.id)
      ORDER BY r.id`,
  )) as ReviewRow[];
}

void main().catch((e: unknown) => {
  logError('review', `回填执行失败：${(e as Error).message}`);
  process.exitCode = 1;
});
