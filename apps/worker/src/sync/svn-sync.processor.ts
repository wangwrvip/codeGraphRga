import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import {
  SVN_PROJECT_LOCK_KEY,
  logInfo,
  logWarn,
  projectWorkdir,
  type CredentialCipher,
  type SvnSyncJobData,
} from '@kb/shared';
import type { SvnAuth, SvnClient } from '@kb/svn-client';
import { SvnError, updateHasChanges } from '@kb/svn-client';
import type { CodegraphClient } from '@kb/codegraph-client';
import { parseCredBlob } from '@kb/kb-core';
import { writeAudit } from './audit';
import { collectExactProjectPaths, collectIndexPaths, collectKnownProjectPaths, hasTrunkFallbackCandidate, upsertFileLastCommits } from './file-last-commit';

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
  /** 调用方已持有本项目执行权（pg 咨询锁）时置 true：watch 路径已在 runProjectWatch 取锁，
   *  管道不得再抢——同进程另一条连接 pg_try 同一把锁必失败，持锁者会被自己跳过。 */
  holdsProjectLock?: boolean;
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
    // watch 路径已在 runProjectWatch 持有本项目咨询锁：直进管道，不得再抢（见 SyncRunOptions）
    if (opts.holdsProjectLock === true) return this.runPipeline(job, opts);

    // 队列路径的执行权闸门（2026-10-16 项目 9 fg100 的 E155037 事故根因）：watch 首同步
    // checkout 可能长跑（大仓库 >10 分钟），期间管理端 sync/import、历史页回源投来的 job 会对
    // 同一工作副本并发跑 svn → E155037/E155004 级联。watch 侧早已用咨询锁互斥（同键），这里补上
    // 队列侧：拿不到锁就跳过本轮（在途那轮负责把项目带到终态），而不是排队等下一次再撞。
    // 锁与解锁必须落在同一条 QueryRunner 连接上：pg 咨询锁是会话级的，池化下分属两条连接时
    // 解锁会作用在别人的会话（返回 false），本进程握的锁要拖到连接断开才释放——表现为
    // 「该项目此后无论哪条路径都不再同步」。
    const runner = this.ds.createQueryRunner();
    let locked = false;
    try {
      await runner.connect();
      const acquired: Array<{ ok: boolean }> = await runner.query(
        'SELECT pg_try_advisory_lock($1::int,$2::int) AS ok',
        [SVN_PROJECT_LOCK_KEY, job.data.projectId],
      );
      if (acquired[0]?.ok !== true) {
        await writeAudit(this.ds, job.data.projectId, 'svn', 'info', { phase: 'skip', skip: 'lock-busy' });
        logInfo('worker', `项目 ${job.data.projectId} 同步跳过（lock-busy）：另一路同步正在执行，本轮不并发碰工作副本`);
        return;
      }
      locked = true;
      return await this.runPipeline(job, opts);
    } finally {
      if (locked) {
        try {
          // 列名带 ` AS ok`：不带别名时 pg 驱动回的行是 { pg_advisory_unlock: true }，读 .ok 恒 undefined
          const unlocked: Array<{ ok: boolean }> = await runner.query('SELECT pg_advisory_unlock($1::int,$2::int) AS ok', [
            SVN_PROJECT_LOCK_KEY,
            job.data.projectId,
          ]);
          if (unlocked[0]?.ok !== true) {
            logWarn('worker', `项目 ${job.data.projectId} 咨询锁解锁返回 false：本连接可能仍在持锁，需排查看守进程`);
          }
        } catch (e) {
          // 解锁失败不得覆盖原始异常（连接断开时锁随会话释放，只留痕）
          logWarn('worker', `项目 ${job.data.projectId} 咨询锁释放失败：${String(e)}`);
        }
      }
      await runner.release().catch(() => undefined);
    }
  }

  /** 持锁（或本就无需锁）的同步管道本体：状态流转 → 凭据 → svn → 索引 → commits → 游标 */
  private async runPipeline(job: Job<SvnSyncJobData>, opts: SyncRunOptions): Promise<void> {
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
    let svnOutput: string;
    try {
      svnOutput = await this.runSvnOp(op, project, workdir, auth);
      await writeAudit(this.ds, project.id, 'svn', 'ok', { op, workdir });
    } catch (err) {
      await writeAudit(this.ds, project.id, 'svn', 'error', {
        op,
        kind: (err as { kind?: string }).kind ?? 'other',
        message: String((err as Error).message).slice(0, 300),
      });
      throw err; // 交由 BullMQ 重试；重试耗尽由 worker.on('failed') 终态化
    }

    // ②' svn 带回变更 → 记 dirty（索引与工作副本脱钩的时刻）。先落库再同步索引：sync 中途被杀
    //     也不会丢「欠一次同步」，下一轮凭 index_dirty 补做。
    const svnChanged = updateHasChanges(svnOutput);
    if (svnChanged) {
      await repo.update(project.id, { indexDirty: true });
      project.indexDirty = true;
    }

    // ③ 索引（失败不抛出——数据与索引解耦）
    try {
      await this.stepIndex(project, workdir, job.data.mode ?? 'auto', svnChanged);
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
    const info = await this.svn.info(project.svnUrl, auth);
    const repoYoungest = info.revision;
    const pathCtx = { svnUrl: project.svnUrl, repositoryRoot: info.repositoryRoot };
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

    // `/trunk/` 回退所需的「项目已知路径集合」（跨提交交叉验证依据，design 第 7.4 节）。
    // **按需**加载：只有本批确有「精确判定为项目外、但形如 trunk/ 前缀」的路径时才查历史，
    // 否则不付这次查询的代价（多数项目/批次没有 trunk 祖先提交）。
    // 并入本批**精确前缀命中**的路径：同一笔提交里同时含两种前缀时（实测 fg100 有 85 笔）
    // 也能当场交叉验证。集合只含精确命中 → 不自举、不会误收 trunk 独有路径。
    // 查失败 → knownPaths 保持 undefined → 本批不收 /trunk/ 路径（留给有全量视野的回填补齐），
    // 精确前缀命中的路径不受影响。
    let knownPaths: Set<string> | undefined;
    const allChangedFiles = entries.flatMap((e) => e.changedFiles ?? []);
    if (hasTrunkFallbackCandidate(pathCtx, allChangedFiles)) {
      try {
        knownPaths = await collectKnownProjectPaths(this.ds, project.id, pathCtx);
        for (const p of collectExactProjectPaths(pathCtx, allChangedFiles)) knownPaths.add(p);
      } catch (err) {
        knownPaths = undefined;
        logWarn('worker', `项目 ${project.id} 收集已知路径失败，本批不收 /trunk/ 路径（留给回填补齐）：${String(err).slice(0, 300)}`);
      }
    }

    for (const e of entries) {
      await this.ds.query(
        `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (project_id, revision) DO UPDATE SET author=EXCLUDED.author, commit_date=EXCLUDED.commit_date,
           message=EXCLUDED.message, changed_files=EXCLUDED.changed_files`,
        // M-5：防御性截断——超长 author（>128 列宽）/message 会让整条同步永久失败
        [project.id, e.revision, e.author.slice(0, 128), e.date, e.message.slice(0, 20000), JSON.stringify(e.changedFiles)],
      );
      const paths = collectIndexPaths(pathCtx, e.changedFiles ?? [], knownPaths);
      try {
        await upsertFileLastCommits(this.ds, project.id, e.revision, paths);
      } catch (err) {
        try {
          await writeAudit(this.ds, project.id, 'svn', 'error', {
            phase: 'file-revisions-index',
            revision: e.revision,
            message: String(err).slice(0, 300),
          });
        } catch {
          /* 审计失败也不得覆盖原始异常 */
        }
        logWarn('worker', `项目 ${project.id} 最后提交索引写入失败（不阻断同步）：${String(err).slice(0, 300)}`);
      }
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

  /** svn checkout|update，撞工作副本残锁（E155037/E155004：上次操作被中断/被杀留下）时
   *  svn cleanup 后重试一次自愈。重试仍失败则原样上抛（交 BullMQ 重试），不反复 cleanup 轰炸。
   *  返回 svn 输出（checkout 无输出，返回空串）：供 updateHasChanges 判定索引是否需要增量同步。 */
  private async runSvnOp(
    op: 'update' | 'checkout',
    project: ProjectEntity,
    workdir: string,
    auth: SvnAuth | undefined,
  ): Promise<string> {
    const attempt = async (): Promise<string> => {
      if (op === 'update') return (await this.svn.update(workdir, auth)).output;
      await this.svn.checkout(project.svnUrl, workdir, auth);
      return '';
    };
    try {
      return await attempt();
    } catch (err) {
      if (!(err instanceof SvnError) || err.kind !== 'locked') throw err;
      logWarn('worker', `项目 ${project.id}（${project.slug}）工作副本被锁，svn cleanup 后重试一次：${err.message}`);
      await writeAudit(this.ds, project.id, 'svn', 'info', { phase: 'wc-cleanup', op, message: err.message.slice(0, 200) });
      await this.svn.cleanup(workdir);
      return attempt();
    }
  }

  /** 回填用：复用同步同款凭据，取仓库根（只调用一次 svn info） */
  async repositoryRootOf(project: ProjectEntity): Promise<string | undefined> {
    const auth = await this.resolveAuth(project);
    return (await this.svn.info(project.svnUrl, auth)).repositoryRoot;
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

  /** 健康索引跳过（FGV100 接管路径）；有变更或欠同步时走增量 sync；reindex 或缺失时 init+indexAll 重建 */
  private async stepIndex(
    project: ProjectEntity,
    workdir: string,
    mode: 'auto' | 'reindex',
    svnChanged: boolean,
  ): Promise<void> {
    const repo = this.ds.getRepository(ProjectEntity);
    if (mode === 'auto') {
      // 常规轮不得每轮跑 `codegraph status`（缺陷 E）：它要扫描整个工作副本算 pendingChanges
      // ——fgv100（3k 文件）实测 6s，fg100（216k 文件 / 16G）远超 status() 的 60s 超时；
      // 超时被这里当成「索引不健康」→ 每轮全量重建（实测 24.6 分钟一轮、下一轮再来一次）。
      // `index_status=ready` 是**本管道上一次完整建索引成功**的既成事实，db 文件在即可信；
      // status 只留给「状态未知」的场景（首次接管、上次在 building 中途被杀）作健康探测。
      let healthy = project.indexStatus === 'ready' && existsSync(join(workdir, '.codegraph', 'codegraph.db'));
      if (!healthy) {
        const st = await this.codegraph.status(workdir);
        if (st.ok) {
          await repo.update(project.id, { indexStatus: 'ready' });
          healthy = true; // FGV100 接管路径
        }
      }
      if (healthy) {
        // 空闲轮（svn 无变更且不欠同步）零成本：不跑 status、不跑 sync。fg100 上哪怕无变更
        // 的 sync 也要 18.6s（216k 文件 stat 全树），不能每轮白付。
        if (svnChanged || project.indexDirty) return this.syncIndex(project, workdir);
        await writeAudit(this.ds, project.id, 'index', 'info', { op: 'skip-healthy' });
        return;
      }
    }
    await repo.update(project.id, { indexStatus: 'building' });
    await this.codegraph.init(workdir);
    await this.codegraph.indexAll(workdir, { force: mode === 'reindex' });
    // 全量建完就不再欠增量同步：dirty 一并清零
    await repo.update(project.id, { indexStatus: 'ready', indexDirty: false });
    await writeAudit(this.ds, project.id, 'index', 'ok', { op: mode === 'reindex' ? 'rebuild' : 'build' });
  }

  /**
   * 让索引追上工作副本（`codegraph sync`，只处理上次索引之后的变更）。
   *
   * 失败**不抛、不改 index_status**：sync 失败只说明索引暂时落后，下一轮凭 index_dirty 重试即可。
   * 若把 index_status 置 error，下一轮会退回 `status` 探针——fg100（216k 文件）上必然 60s 超时，
   * 被误判为索引不健康而触发全量重建，重新变成 24 分钟一轮的死循环（缺陷 E 的回头路）。
   */
  private async syncIndex(project: ProjectEntity, workdir: string): Promise<void> {
    const repo = this.ds.getRepository(ProjectEntity);
    try {
      await this.codegraph.sync(workdir);
      await repo.update(project.id, { indexDirty: false });
      await writeAudit(this.ds, project.id, 'index', 'ok', { op: 'sync' });
    } catch (err) {
      const message = String((err as Error).message).slice(0, 300);
      await writeAudit(this.ds, project.id, 'index', 'error', { op: 'sync', message });
      logWarn('worker', `项目 ${project.id}（${project.slug}）索引增量同步失败（保持 dirty，下轮重试）：${message}`);
    }
  }

  private async productSlug(productId: number): Promise<string> {
    const rows: Array<{ slug: string }> = await this.ds.query('SELECT slug FROM products WHERE id=$1', [productId]);
    return rows[0]?.slug ?? `product-${productId}`;
  }
}
