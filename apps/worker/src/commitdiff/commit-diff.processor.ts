import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import {
  COMMIT_DIFF_MAX_BYTES, joinSubPath, logInfo, logWarn, parseUnifiedDiff, toProjectRelativePath,
  type CommitDiffJobData, type CredentialCipher, type DiffFile,
} from '@kb/shared';
import { SvnClient, decodeDiffSections, type SvnAuth } from '@kb/svn-client';
import { resolveAuth } from '../review/review-files.store';
import { writeAudit } from '../sync/audit';

/**
 * 历史页 diff 按需落库（commit_diffs 表的写入面）。
 *
 * 为什么在 worker：api 容器（Alpine svn + openssl3）对弱证书 SVN 服务器必然 E230001，
 * 「查看 diff / 对比」从 api 实时拉永远 503；worker 部署在宿主（svn 可通）是唯一能拉
 * diff 的进程。api 只读 commit_diffs，未命中入队本队列并回 202，前端轮询到落库完成。
 *
 * 与 review_files 的取数口径完全一致（diffRaw + decodeDiffSections 按段判定 GBK/UTF-8 +
 * parseUnifiedDiff + toProjectRelativePath），同一文件在评审页与历史页看到的中文注释一致。
 * 无评审侧的截断语义：历史 diff 是「完整查看」用途，只有整条 64MB 落库上限（超限判失败）。
 *
 * 失败语义：拉取/落库失败**落 error 行不抛**（BullMQ attempts=1，靠 error 行冷却窗限流，
 * 窗口外由 api 自动重新入队）——用户手点重试不该堆出一串重试 job。
 */
export interface CommitDiffProcessorDeps {
  ds: DataSource;
  svn: SvnClient;
  cipher: CredentialCipher | null;
}

export type CommitDiffProcessor = (job: { data: CommitDiffJobData }) => Promise<void>;

export async function processCommitDiff(deps: CommitDiffProcessorDeps, data: CommitDiffJobData): Promise<void> {
  try {
    const files = await fetchAndNormalize(deps, data);
    const payload = JSON.stringify(files);
    if (Buffer.byteLength(payload, 'utf8') > COMMIT_DIFF_MAX_BYTES) {
      throw new Error(`diff 超过落库上限（${COMMIT_DIFF_MAX_BYTES} 字节），不予存储`);
    }
    await upsert(deps.ds, data, { status: 'ok', files: payload });
    await writeAudit(deps.ds, data.projectId, 'svn', 'ok', {
      phase: 'commit-diff-stored', kind: data.kind, fromRev: data.fromRev, toRev: data.toRev,
      path: data.path ?? null,
      files: files.length, bytes: Buffer.byteLength(payload, 'utf8'),
    });
    logInfo(
      'commit-diff',
      `项目 ${data.projectId} ${data.kind} r${data.fromRev}:r${data.toRev}${data.path ? ` @${data.path}` : ''}` +
        ` 落库完成：${files.length} 个文件、${Buffer.byteLength(payload, 'utf8')} 字节`,
    );
  } catch (e) {
    const message = String((e as Error).message).slice(0, 500);
    logWarn('commit-diff', `项目 ${data.projectId} ${data.kind} r${data.fromRev}:r${data.toRev}${data.path ? ` @${data.path}` : ''} 拉取失败：${message}`);
    await upsert(deps.ds, data, { status: 'error', errorText: message });
    await writeAudit(deps.ds, data.projectId, 'svn', 'error', {
      phase: 'commit-diff-failed', kind: data.kind, fromRev: data.fromRev, toRev: data.toRev,
      path: data.path ?? null, message,
    }).catch(() => undefined); // 审计自身失败不能二次打断
  }
}

/** 拉取 + 归一（与 review-files.store 同口径，杜绝两处漂移）。
 *  data.path 存在时只对 `${svnUrl}/${path}` 子树做 diff（大修订下单文件/子目录秒级，
 *  实测见 shared/dto.ts 的 CommitDiffJobData.path 注释）；Index 路径是子树锚定相对，
 *  joinSubPath 补回前缀保证落库路径恒为项目相对坐标系。 */
async function fetchAndNormalize(deps: CommitDiffProcessorDeps, data: CommitDiffJobData): Promise<DiffFile[]> {
  const project = await deps.ds.getRepository(ProjectEntity).findOneBy({ id: data.projectId });
  if (!project) throw new Error(`项目 ${data.projectId} 不存在`);
  const auth: SvnAuth | undefined = await resolveAuth(deps, project);
  const sub = data.path?.replace(/^\/+|\/+$/g, '') ?? '';
  const url = sub ? `${project.svnUrl.replace(/\/+$/, '')}/${sub}` : project.svnUrl;
  const raw = await deps.svn.diffRaw(url, data.fromRev, data.toRev, auth);
  const text = decodeDiffSections(raw);
  return parseUnifiedDiff(text).map((f) => ({ ...f, path: joinSubPath(sub, toProjectRelativePath(project.svnUrl, f.path)) }));
}

/** upsert：同 (project,kind,from,to,path) 重复拉取覆盖旧结果（error → ok 自愈也在同一条路上）。
 *  path 列空串 = 整修订、非空 = 子路径级，两形态各自独立冷却/覆盖，互不挤占。 */
async function upsert(
  ds: DataSource,
  data: CommitDiffJobData,
  result: { status: 'ok'; files: string } | { status: 'error'; errorText: string },
): Promise<void> {
  await ds.query(
    `INSERT INTO commit_diffs (project_id, kind, from_rev, to_rev, path, files, status, error_text, fetched_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, now())
     ON CONFLICT (project_id, kind, from_rev, to_rev, path) DO UPDATE
     SET files = $6::jsonb, status = $7, error_text = $8, fetched_at = now()`,
    [
      data.projectId, data.kind, data.fromRev, data.toRev, data.path?.replace(/^\/+|\/+$/g, '') ?? '',
      result.status === 'ok' ? result.files : '[]',
      result.status, result.status === 'ok' ? null : result.errorText,
    ],
  );
}
