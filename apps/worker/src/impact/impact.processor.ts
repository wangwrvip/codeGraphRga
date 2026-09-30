import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import { ProjectEntity } from '@kb/db';
import {
  buildBrowseUrl,
  loadPlatformConfig,
  logError,
  logInfo,
  logWarn,
  notifyJobId,
  parseUnifiedDiff,
  projectWorkdir,
  reviewJobId,
  toProjectRelativePath,
  type CommitImpact,
  type CredentialCipher,
  type NotifyJobData,
  type PlatformConfig,
  type ReviewJobData,
} from '@kb/shared';
import type { SvnAuth, SvnClient } from '@kb/svn-client';
import type { ImpactRef } from '@kb/codegraph-client';
import { parseCredBlob } from '@kb/kb-core';
import { computeImpact } from './compute';
import type { NodeLookup } from './node-lookup';
import { writeAudit } from '../sync/audit';

/** 通知 job 名（T7 消费）与评审 job 名（T8 消费）：载荷同为 {projectId, revisions, batchId} */
export const NOTIFY_JOB_NAME = 'notify';
export const REVIEW_JOB_NAME = 'review';

export interface ImpactDeps2 {
  ds: DataSource;
  svn: SvnClient;
  /** 主密钥可用时由 worker 装配；为 null 时带凭据项目会整批降级（与 SyncWorkerService 同款语义） */
  cipher: CredentialCipher | null;
  lookupFactory: (workdir: string) => NodeLookup;
  callersFactory: (workdir: string) => (s: string) => Promise<ImpactRef[]>;
  /** 下游投递面；生产按 job 名路由到 notify / review 两条队列（见 ImpactWorkerService） */
  queue: Queue<NotifyJobData | ReviewJobData>;
}

/**
 * 一批次的执行上下文。
 *
 * `attempt` = 这个 impact job 是第几次执行（BullMQ 的 `job.attemptsMade`，**首投为 0**）。
 * 下游投递要靠它区分两种「同一个 jobId 再来一次」，语义见 `enqueueDownstream`。
 */
export interface ImpactRunOptions {
  attempt?: number;
}

/** 一批次只准备一次的外部面（见 prepare） */
interface Prepared {
  svnUrl: string;
  /** 解密后的 svn 凭据；匿名项目为 undefined（svn diff 必须原样带上它，否则带凭据项目会立即被 E170001 拒掉） */
  auth: SvnAuth | undefined;
  lookup: NodeLookup;
  callers: (s: string) => Promise<ImpactRef[]>;
  url: (loc: { path: string; line: number }) => string;
}

const REASON_MAX = 300;

/**
 * 影响面任务的编排层（design §2.1/§2.3）：逐 revision 取 diff → 算影响面 → 落 commits.impact，
 * 末尾无论成功失败都投递 notify 与 review 两个 job。
 *
 * 失败语义刻意「宽进」：影响面是**通知与评审页的质量项**，算不出来只降级（unavailable + reason），
 * 绝不让缺索引/缺权限把「这个提交发生了」这件事一起吞掉——通知必须照发，评审必须照建。
 * 因此本类不抛错给 BullMQ（除数据库本身不可用）：所有降级都在本层收口并落库。
 */
export class ImpactProcessor {
  private readonly ds: DataSource;
  private readonly svn: SvnClient;
  private readonly cipher: CredentialCipher | null;
  private readonly lookupFactory: (workdir: string) => NodeLookup;
  private readonly callersFactory: (workdir: string) => (s: string) => Promise<ImpactRef[]>;
  private readonly queue: Queue<NotifyJobData | ReviewJobData>;
  private readonly cfg: PlatformConfig;

  constructor(deps: ImpactDeps2) {
    this.ds = deps.ds;
    this.svn = deps.svn;
    this.cipher = deps.cipher;
    this.lookupFactory = deps.lookupFactory;
    this.callersFactory = deps.callersFactory;
    this.queue = deps.queue;
    this.cfg = loadPlatformConfig(process.cwd());
  }

  /** 处理一批 revision：返回本批里 level !== 'unavailable' 的 revision 数（回执/告警口径） */
  async runBatch(projectId: number, revisions: number[], batchId: string, opts: ImpactRunOptions = {}): Promise<number> {
    const startedAt = Date.now();
    logInfo('impact', `影响面批次开始：项目 ${projectId}，${revisions.length} 个 revision（batchId=${batchId}）`);
    let ok = 0;
    try {
      let prepared: Prepared;
      try {
        prepared = await this.prepare(projectId);
      } catch (e) {
        // 准备失败（索引库缺失/损坏、项目行不存在）→ 整批标 unavailable **并逐 revision 落库**：
        // 「算不出来」本身要留痕，而且下游通知依赖 commits 行（不能因为没有影响面就连通知一起不发）
        await this.markUnavailable(projectId, revisions, e);
        return ok; // 下游投递在 finally 里照常执行
      }

      try {
        // 逐 revision：算 + 落库。这里的失败**不吞**——连 UPDATE 都失败的批次说明数据库/连接已不可信，
        // 交给 BullMQ 重试（下游投递仍在 finally 执行；jobId 固定，重试不会重复投递）
        for (const revision of revisions) {
          const impact = await this.computeOne(prepared, revision);
          if (impact.level !== 'unavailable') ok += 1;
          else logWarn('impact', `项目 ${projectId} r${revision} 影响面降级 unavailable：${impact.reason ?? '未知原因'}`);
          // 每 revision 一次 UPDATE，与 commits 行一一对应（不同 revision 互不覆盖）
          await this.ds.query('UPDATE commits SET impact=$1 WHERE project_id=$2 AND revision=$3', [
            JSON.stringify(impact),
            projectId,
            revision,
          ]);
        }
      } finally {
        closeLookup(prepared.lookup);
      }
      return ok;
    } finally {
      await this.enqueueDownstream(projectId, revisions, batchId, opts.attempt ?? 0);
      logInfo('impact', `影响面批次完成：项目 ${projectId} 可用 ${ok}/${revisions.length} 条，耗时 ${Date.now() - startedAt}ms`);
    }
  }

  /** 准备一次批处理的外部面：项目行 + 解密后的凭据 + 索引库句柄 + 调用方取数 + 定位链接生成 */
  private async prepare(projectId: number): Promise<Prepared> {
    const project = await this.ds.getRepository(ProjectEntity).findOneBy({ id: projectId });
    if (!project) throw new Error(`项目 ${projectId} 不存在，无法计算影响面`);
    const productSlug = await this.productSlug(project.productId);
    const workdir = projectWorkdir(this.cfg.productsRoot, productSlug, project.slug);
    const auth = await this.resolveAuth(project);
    const { slug, svnUrl } = project;
    return {
      svnUrl,
      auth,
      lookup: this.lookupFactory(workdir),
      callers: this.callersFactory(workdir),
      url: (loc) => buildBrowseUrl({ productSlug, projectSlug: slug, ...loc }),
    };
  }

  /**
   * api 加密 / worker 解密（与 svn-sync.processor.resolveAuth 同款口径，含 cred 审计、**只记掩码**）。
   * blob 的 JSON 解析已抽到 kb-core 的 parseCredBlob（mTLS 起两处必须同口径读 5 字段），
   * 解密与审计仍留在各自文件。匿名项目返回 undefined。
   */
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

  private async productSlug(productId: number): Promise<string> {
    const rows: Array<{ slug: string }> = await this.ds.query('SELECT slug FROM products WHERE id=$1', [productId]);
    return rows[0]?.slug ?? `product-${productId}`;
  }

  /** 整批标 unavailable：逐 revision 落库（单条 UPDATE 失败只忽略它自己，不影响其余 revision） */
  private async markUnavailable(projectId: number, revisions: number[], err: unknown): Promise<void> {
    const reason = String((err as Error).message).slice(0, REASON_MAX);
    logWarn('impact', `项目 ${projectId} 的影响面整批降级：${reason}`);
    for (const revision of revisions) {
      const body = JSON.stringify({ level: 'unavailable', computed_at: new Date().toISOString(), reason, files: [] });
      await this.ds
        .query('UPDATE commits SET impact=$1 WHERE project_id=$2 AND revision=$3', [body, projectId, revision])
        .catch(() => undefined);
    }
  }

  /** 单个 revision：svn diff → 解析 + 剥项目路径 → computeImpact（任何失败都降级成 unavailable） */
  private async computeOne(prep: Prepared, revision: number): Promise<CommitImpact> {
    try {
      // 与 change 3 的 commits diff 同口径：`svn diff -r N-1:N <项目 URL>`，**必须带上 auth**——
      // BASE_SVN_FLAGS 含 --non-interactive，带凭据项目匿名调用会立刻 E170001/E215004
      const stdout = await this.svn.diff(prep.svnUrl, revision - 1, revision, prep.auth);
      const files = parseUnifiedDiff(stdout).map((f) => ({
        ...f,
        path: toProjectRelativePath(prep.svnUrl, f.path),
      }));
      return await computeImpact(files, { lookup: prep.lookup, callers: prep.callers, url: prep.url });
    } catch (e) {
      // svn 不可达 / 无权限 / 路径异常：这一条 revision 的影响面算不出来，但不阻塞通知与评审
      return {
        level: 'unavailable',
        computed_at: new Date().toISOString(),
        reason: String((e as Error).message).slice(0, REASON_MAX),
        files: [],
      };
    }
  }

  /**
   * 末尾投递：notify 与 review 各自 try/catch + 审计，互不阻塞（一个队列挂了不该拖住另一个）。
   *
   * 每一跳入队前**先查同 jobId 的既有 job**：`notifyJobId/reviewJobId(projectId, batchId)` 与 batchId 一样
   * 内容无关，所以「重放同一批次」（游标回拨是运维唯一的重放手段）会撞上同一个 jobId，而该 job 还在
   * bullmq 的 completed/failed 集合里时 `queue.add` 会**静默 no-op**（不抛错、返回旧 job）—— 上游
   * （watch→impact）修好之后，影响的只是「影响面会重算」，用户依旧收不到通知、建不出评审。
   *
   * **`attempt`（= job.attemptsMade）必须参与判定**，因为「同一个 jobId 再来一次」有两种来源：
   * - **运维重放**：人删掉旧 job 后**新投**一个 ⇒ 新 job 的 `attemptsMade === 0` ⇒ 下游已 completed 时
   *   要 `remove()` 后重投，否则重放永远不生效；
   * - **BullMQ 自动重试**：**同一个 job** 再次执行 ⇒ `attemptsMade > 0`。此时 `completed` 意味着用户
   *   **已经收到过**这批通知，再投一次就是用户可见的重复通知 —— 正是本 change 反复防的聚合轰炸失败模式。
   *   （触发链：`UPDATE commits.impact` 抛错 → 本 finally 已把下游投出去且已被消费 → 5s backoff 后重试。）
   *   而 `failed` 只说明从没投成功过，重投是**补救而不是重复**，故不受 attempt 影响。
   *
   * 两跳各自独立判定：一条走重放、另一条走在途去重，互不影响（生产上「notify 已投、review 还没投就死了」
   * 是常态，历史状态本来就可能不一样）。与 apps/api/src/queue/sync-queue.service.ts 的 enqueueSync 同一模式。
   */
  private async enqueueDownstream(projectId: number, revisions: number[], batchId: string, attempt: number): Promise<void> {
    const data = { projectId, revisions, batchId };
    const jobs: Array<{ name: string; jobId: string; kind: 'notify' | 'review' }> = [
      { name: NOTIFY_JOB_NAME, jobId: notifyJobId(projectId, batchId), kind: 'notify' },
      { name: REVIEW_JOB_NAME, jobId: reviewJobId(projectId, batchId), kind: 'review' },
    ];
    for (const j of jobs) {
      try {
        const existing = await this.queue.getJob(j.jobId);
        if (existing) {
          const state = await existing.getState();
          // 只有 failed 与「重放时已 completed」才重投；自动重试遇到 completed 视为已送达 → 跳过
          const rerun = state === 'failed' || (state === 'completed' && attempt === 0);
          if (rerun) {
            await existing.remove();
            await writeAudit(this.ds, projectId, 'impact', 'info', {
              phase: 'downstream-rerun',
              kind: j.kind,
              batchId,
              jobId: j.jobId,
              state,
              attempt,
            });
          } else {
            await writeAudit(this.ds, projectId, 'impact', 'info', {
              phase: 'downstream-duplicate',
              kind: j.kind,
              batchId,
              jobId: j.jobId,
              state,
              attempt,
            });
            continue; // 在途 / 已送达 = 真幂等：本次不投，也不写任何成功审计
          }
        }
        await this.queue.add(j.name, data, {
          jobId: j.jobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: { age: 86_400, count: 200 },
          removeOnFail: { age: 86_400 },
        });
        // 成功审计只在实际投出去之后写（旧实现在 add 之后无条件写：去重被静默吞掉时它就成了谎报）
        await writeAudit(this.ds, projectId, j.kind, 'ok', { phase: 'enqueue', batchId, jobId: j.jobId, revisions: revisions.length });
      } catch (e) {
        const message = String((e as Error).message).slice(0, REASON_MAX);
        logError('impact', `项目 ${projectId} 批次 ${batchId} 投递 ${j.name} 失败：${message}`);
        try {
          await writeAudit(this.ds, projectId, j.kind, 'error', { phase: 'enqueue', batchId, jobId: j.jobId, message });
        } catch (auditErr) {
          // 审计也写不进去（多半是数据库本身的问题）时不再上抛：影响面已落库，重试只会重复这一轮
          logError('impact', `投递失败审计未写入：${String(auditErr)}`);
        }
      }
    }
  }
}

/** NodeLookup 契约只声明两个查询方法；SqliteNodeLookup 额外持有 SQLite 句柄，需要归还（防连接泄漏） */
function closeLookup(lookup: NodeLookup): void {
  const close = (lookup as { close?: () => void }).close;
  if (typeof close === 'function') {
    try {
      close.call(lookup);
    } catch (e) {
      logWarn('impact', `索引库句柄关闭失败：${String(e)}`);
    }
  }
}
