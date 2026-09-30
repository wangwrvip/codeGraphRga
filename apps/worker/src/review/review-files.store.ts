import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import {
  REVIEW_FILE_MAX_BYTES,
  REVIEW_FILES_TOTAL_BUDGET_BYTES,
  logInfo,
  logWarn,
  parseUnifiedDiff,
  toProjectRelativePath,
  type CredentialCipher,
  type DiffFile,
  type DiffHunk,
} from '@kb/shared';
import { SvnClient, decodeDiffSections, type SvnAuth } from '@kb/svn-client';
import { parseCredBlob } from '@kb/kb-core';
import { writeAudit } from '../sync/audit';

/**
 * 评审变更文件落库（review_files 表的写入面）。
 *
 * 为什么落库：api 容器（Alpine svn 1.14.5 + openssl 3）对弱证书 SVN 服务器必然 E230001，
 * 评审页**无法**从 api 实时拉 diff；worker 部署在宿主（svn 1.9 可通），是唯一能拉 diff 的
 * 进程——建评审时拉一次、按文件存结构化 hunks，api 此后只读库。
 *
 * 容量纪律（常量语义见 shared/constants.ts）：单文件超 REVIEW_FILE_MAX_BYTES 丢尾部 hunk
 * （is_truncated，±N 计数仍全量）；单评审超总预算后续只存元数据（skipped）。
 * r4161 实测 2059 文件 / 17.5MB 原始 diff，预算上限保证超大评审不把库写爆。
 */

export interface ReviewFilesStoreDeps {
  ds: DataSource;
  svn: SvnClient;
  cipher: CredentialCipher | null;
}

/** 落库计划行（与 review_files 列一一对应） */
export interface ReviewFilesPlanRow {
  path: string;
  additions: number;
  deletions: number;
  isBinary: boolean;
  isTruncated: boolean;
  skipped: boolean;
  hunks: DiffHunk[];
}

export interface ReviewFilesStoreResult {
  stored: number;
  truncated: number;
  skipped: number;
}

/** svn diff 原文里二进制文件的识别：svn 对二进制打
 *  `Cannot display: file marked as a binary type.`（无 @@ hunk），该段所属 Index path 即二进制。
 *  返回**原文路径**（仓库根锚定）——与 parseUnifiedDiff 的 path 同源，归一由调用方统一做。 */
export function binaryPathsOf(diffText: string): Set<string> {
  const paths = new Set<string>();
  let cur: string | null = null;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('Index: ')) cur = line.slice(7).trim();
    else if (cur && line.startsWith('Cannot display: file marked as a binary type')) paths.add(cur);
  }
  return paths;
}

function hunkBytes(h: DiffHunk): number {
  return Buffer.byteLength(JSON.stringify(h), 'utf8');
}

/**
 * 截断计划（纯函数）：逐文件先过单文件上限、再过单评审总预算。
 * - ±N 计数**始终保留全量解析结果**——徽标不骗人，评审仍能看到真实改动规模；
 * - 单文件超限：丢弃触发超限的 hunk 及其后全部（isTruncated=true，已收的前段保留）；
 * - 总预算耗尽：其后所有文件 hunks=[]（skipped=true，元数据照存，列表完整性不受影响）。
 */
export function planReviewFiles(files: DiffFile[], binaryPaths: Set<string>): ReviewFilesPlanRow[] {
  const rows: ReviewFilesPlanRow[] = [];
  let total = 0;
  let budgetExhausted = false;
  for (const f of files) {
    const hunks: DiffHunk[] = [];
    let isTruncated = false;
    let skipped = false;
    if (budgetExhausted) {
      skipped = true;
    } else {
      let fileSize = 0;
      for (const h of f.hunks) {
        const size = hunkBytes(h);
        if (total + size > REVIEW_FILES_TOTAL_BUDGET_BYTES) {
          budgetExhausted = true;
          break;
        }
        if (fileSize + size > REVIEW_FILE_MAX_BYTES) {
          isTruncated = true;
          break;
        }
        hunks.push(h);
        fileSize += size;
        total += size;
      }
      // 总预算在本文件中途耗尽：已收的前段保留（isTruncated），一段没收到的记 skipped
      if (budgetExhausted && hunks.length < f.hunks.length) {
        isTruncated = true;
        if (hunks.length === 0) skipped = true;
      }
    }
    rows.push({
      path: f.path,
      additions: f.additions,
      deletions: f.deletions,
      isBinary: binaryPaths.has(f.path),
      isTruncated,
      skipped,
      hunks,
    });
  }
  return rows;
}

/** 多行 INSERT 的分块上限：pg 协议单语句参数上限 65535，8 列 × 200 行 = 1600，余量充足 */
const INSERT_CHUNK = 200;

/**
 * 分块 INSERT 包一层**事务**：2059 文件拆 11 块，任一块失败整体回滚。半截状态比没有更糟——
 * ensureFiles/backfill 的 count>0 幂等闸会把重试挡在门外（r4161 的 NUL 落库事故即此形态，
 * 幸而当时第 1 块就炸；块边界失败就必须手工 DELETE 才能重拉）。
 */
async function insertPlan(ds: DataSource, reviewId: number, plan: ReviewFilesPlanRow[]): Promise<void> {
  await ds.transaction(async (tm) => {
    for (let i = 0; i < plan.length; i += INSERT_CHUNK) {
      const chunk = plan.slice(i, i + INSERT_CHUNK);
      const values: string[] = [];
      const params: unknown[] = [];
      chunk.forEach((r, j) => {
        const b = j * 8;
        values.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8}::jsonb)`);
        params.push(reviewId, r.path, r.additions, r.deletions, r.isBinary, r.isTruncated, r.skipped, JSON.stringify(r.hunks));
      });
      // ON CONFLICT DO NOTHING：与 reviews 的建评审幂等纪律一致，重放（ensureFiles/回填）安全
      await tm.query(
        `INSERT INTO review_files (review_id, path, additions, deletions, is_binary, is_truncated, skipped, hunks)
         VALUES ${values.join(', ')}
         ON CONFLICT (review_id, path) DO NOTHING`,
        params,
      );
    }
  });
}

/**
 * 拉取并落库单个评审的变更文件（失败抛错；不阻塞评审创建请用 storeReviewFilesSafe）。
 * 编码口径：diffRaw 保原始字节 + decodeDiffSections 按 Index 段逐段判定（fgv100 是
 * GBK 注释与 UTF-8 文档混编的仓库，整块二选一会把少数派解坏——r4161 实测），
 * 与 ai-review 的 diff 取数必须同源，否则 AI 与人工看到的中文不一致。
 */
export async function storeReviewFiles(
  deps: ReviewFilesStoreDeps,
  projectId: number,
  reviewId: number,
  revision: number,
): Promise<ReviewFilesStoreResult> {
  const project = await deps.ds.getRepository(ProjectEntity).findOneBy({ id: projectId });
  if (!project) throw new Error(`项目 ${projectId} 不存在，无法拉取评审 diff`);

  const auth = await resolveAuth(deps, project);
  const raw = await deps.svn.diffRaw(project.svnUrl, revision - 1, revision, auth);
  const text = decodeDiffSections(raw);
  const binary = new Set([...binaryPathsOf(text)].map((p) => toProjectRelativePath(project.svnUrl, p)));
  const files = parseUnifiedDiff(text).map((f) => ({ ...f, path: toProjectRelativePath(project.svnUrl, f.path) }));
  const plan = planReviewFiles(files, binary);
  await insertPlan(deps.ds, reviewId, plan);
  return {
    stored: plan.length,
    truncated: plan.filter((r) => r.isTruncated).length,
    skipped: plan.filter((r) => r.skipped).length,
  };
}

/**
 * storeReviewFiles 的安全包装：任何失败只写 error 审计、返回 null，**绝不向上抛**——
 * diff 拉取/落库是评审的增强面而非成立条件，「文件没存上」不能让评审建不出来
 * （与 reconcileEffects「补偿缺失副作用」的纪律配套：重放时会经 ensureFiles 补拉）。
 */
export async function storeReviewFilesSafe(
  deps: ReviewFilesStoreDeps,
  projectId: number,
  reviewId: number,
  revision: number,
): Promise<ReviewFilesStoreResult | null> {
  try {
    const result = await storeReviewFiles(deps, projectId, reviewId, revision);
    await writeAudit(deps.ds, projectId, 'review', 'ok', {
      phase: 'files-stored', reviewId, revision, ...result,
    });
    logInfo(
      'review',
      `评审 ${reviewId}（项目 ${projectId} r${revision}）变更文件落库完成：${result.stored} 个文件` +
        (result.truncated + result.skipped > 0 ? `（截断 ${result.truncated}，跳过 ${result.skipped}）` : ''),
    );
    return result;
  } catch (e) {
    const message = String((e as Error).message).slice(0, 500);
    logWarn('review', `评审 ${reviewId} 的变更文件落库失败：${message}`);
    await writeAudit(deps.ds, projectId, 'review', 'error', {
      phase: 'files-store-failed', reviewId, revision, message,
    }).catch(() => undefined); // 审计自身失败不能二次打断调用方
    return null;
  }
}

/** 评审是否已有变更文件行（existing 分支的 ensureFiles 据此判断要不要补拉） */
export async function countReviewFiles(ds: DataSource, reviewId: number): Promise<number> {
  const rows = (await ds.query('SELECT count(*)::int AS n FROM review_files WHERE review_id=$1', [reviewId])) as Array<{ n: number }>;
  return rows[0]?.n ?? 0;
}

/** 解密后的 svn 凭据；匿名项目为 undefined（审计只记掩码，不落明文）。
 *  本文件曾是 resolveAuth 的第四份拷贝（svn-sync / impact / ai-review-worker 先例，
 *  各自 private 不可复用）；commit-diff 队列（历史页 diff 按需落库）起改为**导出复用**，
 *  不再新增第五份——抽公共 helper 落 @kb/shared 的挂账口径见 ai-review-worker.service.ts 尾注。 */
export async function resolveAuth(
  deps: { ds: DataSource; cipher: CredentialCipher | null },
  project: ProjectEntity,
): Promise<SvnAuth | undefined> {
  if (!project.credEnc) return undefined;
  if (!deps.cipher) throw new Error('主密钥不可用，无法解密凭据（检查 KB_MASTER_KEY）');
  const plaintext = deps.cipher.decrypt({
    enc: project.credEnc, iv: project.credIv as string, tag: project.credTag as string,
  });
  const auth = parseCredBlob(plaintext);
  // 旧存储形态回退：证书曾单独存三元组（mTLS 前的产物）；新写入一律进 blob，blob 优先
  if (!auth.caPem && project.hasCert && project.certEnc) {
    auth.caPem = deps.cipher.decrypt({
      enc: project.certEnc, iv: project.certIv as string, tag: project.certTag as string,
    });
  }
  await writeAudit(deps.ds, project.id, 'cred', 'ok', {
    op: 'decrypt', usernameMasked: project.credUsernameMasked, hasCert: !!auth.caPem,
    hasClientCert: !!auth.clientCertP12Base64,
  });
  return auth;
}
