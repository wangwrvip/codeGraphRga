import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import { logInfo, logWarn, projectWorkdir, type CredentialCipher, type SvnSyncJobData } from '@kb/shared';
import type { SvnAuth, SvnClient } from '@kb/svn-client';
import { SvnError } from '@kb/svn-client';
import type { CodegraphClient } from '@kb/codegraph-client';
import { parseCredBlob } from '@kb/kb-core';
import { writeAudit } from './audit';

type FsProbe = (dir: string) => boolean;

/**
 * 调用方对**游标归属**的显式声明。
 *
 * `last_synced_rev` 同时是两件事：① `svn log -r {last+1}:HEAD` 的起点；② watch 链路发现「新 revision」
 * 的唯一凭据（watch 读同步前后的游标差量，把 (before, after] 交给影响面→通知→评审）。
 *
 * 因此**只有 watch 路径**可以推进它。绕过 watch 直投 `QUEUE_SVN_SYNC` 的路径（管理端
 * `sync`/`import`/`reindex`、历史页自动回源）由裸 `process` 消费：它们一旦也推进游标，watch 下一轮
 * 就读到 before==after、直接返回空批次 —— 那些 revision **永远不会**被算影响面、不会通知、不会建评审，
 * 且不留任何审计（静默）；崩溃恢复时「手动同步到 watch 恢复之间到货的提交」也会被一并吞掉。
 * 手动同步的语义只是「把工作副本追平」，本就不该顺带产出通知/评审。
 *
 * 默认 true 仅为保持既有直接调用语义不变；**生产两个调用点都必须显式声明**：
 * `SyncWorkerService`（队列路径）传 false、`WatchProcessor`（watch 路径）传 true。
 */
export interface SyncRunOptions {
  /** 是否推进 last_synced_rev（= 本次调用是否代表「游标所有者」）。默认 true */
  advanceCursor?: boolean;
}

export class SvnSyncProcessor {
  constructor(
    private readonly ds: DataSource,
    private readonly cipher: CredentialCipher | null,   // 主密钥可用时由 worker 装配；缺失为 null
    private readonly svn: SvnClient,
    private readonly codegraph: CodegraphClient,
    private readonly productsRoot: string,
    private readonly hasWorkingCopy: FsProbe = (dir) => existsSync(join(dir, '.svn')),
  ) {}

  async process(job: Job<SvnSyncJobData>, opts: SyncRunOptions = {}): Promise<void> {
    const repo = this.ds.getRepository(ProjectEntity);
    const project = await repo.findOneByOrFail({ id: job.data.projectId });
    const workdir = projectWorkdir(this.productsRoot, await this.productSlug(project.productId), project.slug);

    await repo.update(project.id, { status: 'syncing', errorMsg: null });
    const startedAt = Date.now();
    logInfo(
      'worker',
      `同步开始：项目 ${project.id}（${project.slug}）mode=${job.data.mode ?? 'auto'}，游标起点 r${project.lastSyncedRev ?? '（无，首同步）'}`,
    );
    await writeAudit(this.ds, project.id, 'svn', 'info', { phase: 'start', jobId: String(job.id), mode: job.data.mode ?? 'auto' });

    // ① 解密凭据（api 加密 / worker 解密；每次解密写 cred 审计）
    const auth = await this.resolveAuth(project);

    // ② svn checkout | update（失败抛 SvnError → BullMQ 指数退避重试 3 次）
    const op = this.hasWorkingCopy(workdir) ? 'update' : 'checkout';
    try {
      if (op === 'update') {
        await this.svn.update(workdir, auth);
      } else {
        await this.svn.checkout(project.svnUrl, workdir, auth);
      }
      await writeAudit(this.ds, project.id, 'svn', 'ok', { op, workdir });
    } catch (err) {
      await writeAudit(this.ds, project.id, 'svn', 'error', {
        op,
        kind: (err as { kind?: string }).kind ?? 'other',
        message: String((err as Error).message).slice(0, 300),
      });
      throw err; // 交由 BullMQ 重试；重试耗尽由 worker.on('failed') 终态化
    }

    // ③ 索引（失败不抛出——数据与索引解耦）
    try {
      await this.stepIndex(project, workdir, job.data.mode ?? 'auto');
    } catch (err) {
      await repo.update(project.id, { indexStatus: 'error' });
      await writeAudit(this.ds, project.id, 'index', 'error', { message: String((err as Error).message).slice(0, 300) });
      logWarn('worker', `项目 ${project.id}（${project.slug}）索引失败（不阻断同步）：${String((err as Error).message).slice(0, 300)}`);
      // 刻意不 rethrow：svn 数据同步不受索引失败阻断
    }

    // ④ svn log → commits upsert → last_synced_rev 推进
    // `svn log -r N:HEAD` 在 N > HEAD 时不是空结果，而是 `E160006: No such revision N` ——
    // 项目路径最新 == 仓库 HEAD 时（专属仓库常态、svnadmin 临时仓库必现），空闲轮会整轮抛错，
    // 而轮询的稳态就是空闲轮。故先取一次仓库 youngest 判定区间是否合法，无事可做就直接跳过。
    // 注意：这里的 youngest 必须取自 URL 级 `svn info`（其 Revision 即仓库最新修订），
    // 与「路径级 head」不是一回事（后者要用 `svn log --limit 1` 取路径末次变更）——
    // 判定 `-r N:HEAD` 是否合法需要的是仓库 youngest。
    const fromRev = (project.lastSyncedRev ?? 0) + 1;
    const repoYoungest = (await this.svn.info(project.svnUrl, auth)).revision;
    // 只跳过「已追平」。游标**越过** youngest（仓库回滚 / svn_url 改指旧库，或 info 的 Revision
    // 解析回落 0）必须照旧抛错：静默 entries=[] 会让 status=ready、游标不推进、也没有任何错误审计，
    // 表现为「项目再也同步不到 commits，界面却一切正常」。
    if (repoYoungest + 1 < fromRev) {
      throw new SvnError(
        'other',
        `游标 ${project.lastSyncedRev} 已越过仓库 youngest ${repoYoungest}（仓库回滚或 svn_url 变更？）`,
        '',
        'svn log',
      );
    }
    const entries =
      repoYoungest < fromRev ? [] : await this.svn.log(project.svnUrl, { fromRev }, auth);
    for (const e of entries) {
      await this.ds.query(
        `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (project_id, revision) DO UPDATE SET author=EXCLUDED.author, commit_date=EXCLUDED.commit_date,
           message=EXCLUDED.message, changed_files=EXCLUDED.changed_files`,
        // M-5：防御性截断——超长 author（>128 列宽）/message 会让整条同步永久失败
        [project.id, e.revision, e.author.slice(0, 128), e.date, e.message.slice(0, 20000), JSON.stringify(e.changedFiles)],
      );
    }
    const head = entries.reduce((m, e) => Math.max(m, e.revision), project.lastSyncedRev ?? 0);

    // ⑤ 终态回写。游标是否推进由调用点声明（见 SyncRunOptions）：非 watch 路径**不写** last_synced_rev，
    //    把「新 revision 的发现」整批留给 watch 下一轮产出，避免绕过 watch 的同步把批次静默吞掉。
    const advanceCursor = opts.advanceCursor ?? true;
    const patch: Partial<ProjectEntity> = { status: 'ready' };
    if (advanceCursor && head > (project.lastSyncedRev ?? 0)) patch.lastSyncedRev = head;
    await repo.update(project.id, patch);
    await writeAudit(this.ds, project.id, 'svn', 'info', { phase: 'done', head, cursorAdvanced: advanceCursor });
    logInfo(
      'worker',
      `同步完成：项目 ${project.id}（${project.slug}）${op} 本批 ${entries.length} 条提交，head r${head}` +
        `，游标${patch.lastSyncedRev !== undefined ? `推进到 r${patch.lastSyncedRev}` : '不动'}，耗时 ${Date.now() - startedAt}ms`,
    );
  }

  /** api 加密的凭据 blob（mTLS 起单三元组收敛全部 5 字段）→ worker 解密组装 SvnAuth；匿名项目返回 undefined */
  private async resolveAuth(project: ProjectEntity): Promise<SvnAuth | undefined> {
    if (!project.credEnc) return undefined;
    if (!this.cipher) throw new Error('主密钥不可用，无法解密凭据（检查 KB_MASTER_KEY）');
    const plaintext = this.cipher.decrypt({
      enc: project.credEnc,
      iv: project.credIv as string,
      tag: project.credTag as string,
    });
    const auth = parseCredBlob(plaintext);
    // 旧存储形态回退：证书曾单独存三元组（mTLS 前的 prepareCert 产物）；新写入一律进 blob，blob 优先
    if (!auth.caPem && project.hasCert && project.certEnc) {
      auth.caPem = this.cipher.decrypt({
        enc: project.certEnc, iv: project.certIv as string, tag: project.certTag as string,
      });
    }
    // 审计只记事实（用户名掩码/是否证书），不落明文
    await writeAudit(this.ds, project.id, 'cred', 'ok', {
      op: 'decrypt', usernameMasked: project.credUsernameMasked, hasCert: !!auth.caPem,
      hasClientCert: !!auth.clientCertP12Base64,
    });
    return auth;
  }

  /** 健康索引跳过（FGV100 接管路径）；reindex 或缺失时 init+indexAll 重建 */
  private async stepIndex(project: ProjectEntity, workdir: string, mode: 'auto' | 'reindex'): Promise<void> {
    const repo = this.ds.getRepository(ProjectEntity);
    if (mode === 'auto') {
      const st = await this.codegraph.status(workdir);
      if (st.ok) {
        await repo.update(project.id, { indexStatus: 'ready' });
        await writeAudit(this.ds, project.id, 'index', 'info', { op: 'skip-healthy' }); // FGV100 接管路径
        return;
      }
    }
    await repo.update(project.id, { indexStatus: 'building' });
    await this.codegraph.init(workdir);
    await this.codegraph.indexAll(workdir, { force: mode === 'reindex' });
    await repo.update(project.id, { indexStatus: 'ready' });
    await writeAudit(this.ds, project.id, 'index', 'ok', { op: mode === 'reindex' ? 'rebuild' : 'build' });
  }

  private async productSlug(productId: number): Promise<string> {
    const rows: Array<{ slug: string }> = await this.ds.query('SELECT slug FROM products WHERE id=$1', [productId]);
    return rows[0]?.slug ?? `product-${productId}`;
  }
}
