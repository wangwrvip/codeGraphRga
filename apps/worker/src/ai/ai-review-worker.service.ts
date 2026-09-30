import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, Worker, type Job } from 'bullmq';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE, ProjectEntity } from '@kb/db';
import {
  QUEUE_AI_REVIEW,
  AI_ENGINES,
  assertMasterKeyUsable,
  createCredentialCipher,
  loadPlatformConfig,
  logError,
  logInfo,
  logWarn,
  parseUnifiedDiff,
  toProjectRelativePath,
  type AiReviewJobData,
  type ContextSnippet,
  type CredentialCipher,
  type DiffFile,
  type DiffHunk,
  type PlatformConfig,
  type ReviewInput,
} from '@kb/shared';
import { SvnClient, decodeDiffSections, type SvnAuth } from '@kb/svn-client';
import { parseCredBlob } from '@kb/kb-core';
import { NotifyProcessor } from '../notify/notify.processor';
import { NotifyWorkerService } from '../notify/notify-worker.service';
import { llmFromConfig } from '../notify/summary';
import { writeAudit } from '../sync/audit';
import { AiReviewProcessor, type AiReviewResult } from './ai-review.processor';
import { createContextProvider, type ContextProvider } from './context-provider';
import { EngineRegistry } from './engine-registry';

/**
 * 一次初审可能耗时分钟级（claude-headless 单次调用上限 300s，且失败会重跑一次），
 * 锁窗口按「cli 超时 ×2 再留余量」取——与 `ImpactWorkerService` 同一个理由：
 * 锁太短会让长任务被判 stalled 而重复跑一遍初审（重复烧钱、重复写评论）。
 */
const AI_LOCK_MS = 15 * 60_000;

/**
 * AI 初审 worker：装配 `AiReviewProcessor` 的全部外部面，并持有 `QUEUE_AI_REVIEW` 的消费者。
 *
 * 装配位置与 Watch/Impact/Review 三个 worker 同理：处理器的构造参数（`AiReviewDeps`）不是可注入
 * token，注册成 Nest provider 会在启动期 DI 解析失败——由真正需要它的本服务装配并持有，
 * app.module 只登记能自行构造的服务。
 *
 * `notify` 用**自建**的 NotifyProcessor（与 `ReviewWorkerService` 同款），`channelsOf` 直接复用
 * `NotifyWorkerService.channelsFor`——渠道装配（主密钥解密 + createChannels）全仓只此一份。
 * 告警也要走渠道：引擎故障时 admin 可能不在页面上，站内信之外还得有推送。
 *
 * 失败语义：处理器内部已把「引擎故障 / diff 取不到 / 项目没开 AI」收口成 `ai_state='unavailable'`
 * 并落审计与告警，所以这里只在数据库级异常时看到抛错；重试耗尽后补一条终态审计，
 * **不改 projects.status**（初审失败不代表代码同步出了问题，与其余 worker 同口径）。
 */
@Injectable()
export class AiReviewWorkerService implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;
  private queue?: Queue<AiReviewJobData>;
  private processor?: AiReviewProcessor;
  /**
   * 按项目记忆化的引擎注册表（见 `AiReviewDeps.engines` 的说明）。
   * 上限是「开过 AI 初审的项目数」，不在请求路径上增长；条目里只有注册表与两个引擎实例。
   */
  private readonly registries = new Map<number, EngineRegistry>();
  private contextProvider?: ContextProvider;

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly notifyWorker: NotifyWorkerService,
  ) {}

  async onModuleInit(): Promise<void> {
    const cfg = loadPlatformConfig(process.cwd());
    // `loadDiff` 要解密 svn 凭据：主密钥缺失而有密文时，带凭据项目的初审会整片降级成 unavailable，
    // 宁可在启动期就报错（与 api/Sync/Watch/Impact/Notify/Review 一致的拒启语义）
    await assertMasterKeyUsable(this.ds, cfg.masterKey);
    const cipher = cfg.masterKey ? createCredentialCipher(cfg.masterKey) : null;

    const notify = new NotifyProcessor({
      ds: this.ds,
      channelsOf: (projectId) => this.notifyWorker.channelsFor(projectId),
    });
    this.contextProvider = createContextProvider({ ds: this.ds });

    this.queue = new Queue(QUEUE_AI_REVIEW, { connection: cfg.redis });
    this.processor = new AiReviewProcessor({
      ds: this.ds,
      engines: (projectId, workdir) => this.registryFor(cfg, notify, projectId, workdir),
      // 处理器按项目把 workdir 传进来（它读项目行才知道），注册表侧只认构造期的那一个
      contextProvider: (input, workdir) => this.contextProvider!(input, workdir),
      loadDiff: createDiffLoader({ ds: this.ds, svn: new SvnClient(), cipher }),
      notify,
    });

    this.worker = new Worker(QUEUE_AI_REVIEW, (job) => dispatchAiReviewJob(this.processor!, job), {
      connection: cfg.redis,
      // 一次初审会串起 LLM 请求 / claude CLI + codegraph MCP：并发只会互相抢索引库、代理与 CPU
      concurrency: 1,
      lockDuration: AI_LOCK_MS,
    });
    this.worker.on('failed', (job, err) => void this.handleJobFailed(job, err));
    this.worker.on('error', (err) => logError('ai', `worker 异常：${err.message}`));
    logInfo('ai', `已连接 ${QUEUE_AI_REVIEW}（初审，concurrency=1）`);
  }

  /**
   * 取某个项目的引擎注册表（首次访问时装配，之后复用）。
   *
   * 为什么必须**按项目**记忆化：`EngineContext.workdir` 是构造参数（claude-headless 用它当
   * codegraph 索引目录），一个进程级单例只能服务一个项目；而每个任务新建一个又会让 T18 的
   * 「连续 2 次探测失败才降级」计数每次归零 ⇒ 降级永不触发、`reportFallback` 的审计与告警
   * 变成死代码。同一项目跨任务共享注册表，正好同时满足「workdir 正确」与「降级状态活着」。
   */
  private registryFor(cfg: PlatformConfig, notify: NotifyProcessor, projectId: number, workdir: string): EngineRegistry {
    const hit = this.registries.get(projectId);
    if (hit) return hit;

    const registry = new EngineRegistry({
      workdir,
      llm: llmFromConfig(cfg),
      contextProvider: (input: ReviewInput): Promise<ContextSnippet[]> => this.contextProvider!(input, workdir),
      contextBudget: cfg.ai.contextBudget,
      // diffBudget 与 llm-rag 同源：两个引擎对同一份 diff 必须给出一致的截断
      diffBudget: cfg.ai.diffBudget,
      // 影响面预算同理：两个引擎对同一份 commits.impact 也必须给出一致的截断
      impactBudget: cfg.ai.impactBudget,
      // 初审输出预算与请求超时（KB_AI_OUTPUT_BUDGET_TOKENS / KB_AI_REQUEST_TIMEOUT_MS）
      outputBudgetTokens: cfg.ai.outputBudgetTokens,
      requestTimeoutMs: cfg.ai.requestTimeoutMs,
      projectId,
      ds: this.ds,
      notify,
      proxy: cfg.claude.proxy,
      binary: cfg.claude.binary,
    });
    this.registries.set(projectId, registry);
    return registry;
  }

  /**
   * 终态失败：重试未耗尽只告警；耗尽后补一条 `ai/error` 审计。
   *
   * 走到这里说明**处理器自己都没能记账**（连 `ai_state` 的 UPDATE 都失败了，多半是数据库级故障），
   * 所以这里只负责留下最后一行线索；不再发站内信（处理器那条路径才是告警的正常出口，
   * 而它此刻大概也写不进 DB）。
   */
  async handleJobFailed(job: Job<unknown> | undefined, err: Error): Promise<void> {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    const message = err.message.slice(0, 300);
    if (job.attemptsMade < attempts) {
      logWarn('ai', `任务 ${job.id} 第 ${job.attemptsMade}/${attempts} 次失败，将重试：${message}`);
      return;
    }
    const { reviewId } = (job.data ?? {}) as { reviewId?: unknown };
    logError('ai', `任务 ${job.id} 终态失败（评审 ${String(reviewId)}）：${message}`);
    if (typeof reviewId !== 'number') return;

    try {
      const rows = (await this.ds.query(`SELECT project_id FROM reviews WHERE id=$1`, [reviewId])) as Array<{
        project_id: number;
      }>;
      const projectId = rows[0]?.project_id;
      if (typeof projectId !== 'number') return; // 评审行已删：没有可挂靠的项目，审计外键也会拒绝
      await writeAudit(this.ds, projectId, 'ai', 'error', { reason: 'ai-review-job-failed', reviewId, message });
    } catch (e) {
      // 失败路径自身再失败不能把 worker 打挂（与 Watch/Impact/Sync 同款兜底）
      logError('ai', `终态审计写入失败：${errorText(e)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    await this.queue?.close();
  }
}

/**
 * ai-review job 入口。载荷非法**直接抛错**：交给 BullMQ 重试与终态化，而不是当作
 * 「没有可初审的评审」静默跑完（与 `dispatchReviewJob` / `dispatchNotifyJob` 同口径）。
 */
export async function dispatchAiReviewJob(processor: AiReviewProcessor, job: { data?: unknown }): Promise<AiReviewResult> {
  const { reviewId, engine, force } = (job?.data ?? {}) as Partial<AiReviewJobData>;
  if (typeof reviewId !== 'number') throw new Error(`ai-review job 载荷非法：${JSON.stringify(job?.data)}`);
  // 引擎名在这里挡住（而不是静默落 registry 的「未知名→默认」回退）：重跑载荷带的是用户的
  // 明确选择，拼错名字悄悄换成别的引擎，对比实验就直接作废了
  if (engine !== undefined && !AI_ENGINES.includes(engine)) {
    throw new Error(`ai-review job 载荷非法：未知引擎 ${String(engine)}`);
  }
  return processor.run(reviewId, { engine, force: force === true });
}

/**
 * diff 取数面（cached-first）：优先读建评审时落库的 `review_files` 行，无库存或被总预算
 * 截断（skipped）才回退 `svn diff -r N-1:N <项目 URL>` 实时拉取（路径剥成项目相对）。
 *
 * 实时路径的口径与 `ImpactProcessor.computeOne` 同源（路径匹配、行号锚点都靠它对齐）：
 * 少了 `--non-interactive` 之外的凭据，带凭据项目会立刻 E170001/E215004。
 *
 * `resolveAuth` 是本文件里的**第三份**拷贝（svn-sync / impact 先例，各自 private 不可复用）；
 * review-files.store 起又多了第四份。抽公共 helper 应落到 `@kb/shared`（与 `createChannels`
 * 同类），已作为记账交最终审查，不在本任务里顺手改既有文件。
 */
export function createDiffLoader(deps: {
  ds: DataSource;
  svn: SvnClient;
  cipher: CredentialCipher | null;
}): (projectId: number, revision: number) => Promise<DiffFile[]> {
  return async (projectId, revision) => {
    // ① cached-first：建评审时 worker 已把 diff 按文件落进 review_files（唯一能连弱证书 SVN 的
    //    进程只有 worker）。命中且无 skipped ⇒ 直接拼 DiffFile[]：省一次 17.5MB 级实时拉取，
    //    且 AI 与人工评审页看到的是同一份数据（GBK 解码在落库时已做过，不再二次猜编码）。
    //    is_truncated **不**触发回退：256KB 的单文件上限仍远大于引擎的 diff 预算，截掉的尾部
    //    hunk 不会进 prompt；而 skipped（总预算耗尽）意味着输入不完整，必须回退实时拉全量。
    const cached = (await deps.ds.query(
      `SELECT rf.path, rf.additions, rf.deletions, rf.skipped, rf.hunks
         FROM review_files rf JOIN reviews r ON r.id = rf.review_id
        WHERE r.project_id=$1 AND r.revision=$2`,
      [projectId, revision],
    )) as Array<{ path: string; additions: number; deletions: number; skipped: boolean; hunks: DiffHunk[] }>;
    if (cached.length > 0 && !cached.some((f) => f.skipped)) {
      logInfo('ai', `diff 来源=review_files 缓存：${cached.length} 个文件`);
      return cached.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions, hunks: f.hunks }));
    }

    // ② 回退实时拉取：无库存（迁移前的老评审 / 落库失败）或库存被截断。回退路径换成
    //    diffRaw+decodeDiffSections——与落库（review-files.store）同源（GBK 注释与 UTF-8
    //    文档混编仓库逐段解码），AI 与人工看到的中文一致。
    //    来源要落在日志里：实时拉取是 17.5MB 级的慢路径，初审耗时异常时先看这里。
    logInfo(
      'ai',
      `diff 来源=实时拉取：${cached.length === 0 ? 'review_files 无库存' : '库存被总预算截断（skipped），输入不完整'}`,
    );
    const project = await deps.ds.getRepository(ProjectEntity).findOneBy({ id: projectId });
    if (!project) throw new Error(`项目 ${projectId} 不存在，无法取 diff`);

    const auth = await resolveAuth(deps, project);
    const raw = await deps.svn.diffRaw(project.svnUrl, revision - 1, revision, auth);
    const files = parseUnifiedDiff(decodeDiffSections(raw)).map((f) => ({
      ...f,
      path: toProjectRelativePath(project.svnUrl, f.path),
    }));
    // 与缓存命中行同口径记文件数（observability：diff 加载结果要带数量，两分支一致）
    logInfo('ai', `diff 实时拉取完成：${files.length} 个文件`);
    return files;
  };
}

/** 解密后的 svn 凭据；匿名项目为 undefined（审计只记掩码，不落明文）。
 *  blob 解析与 svn-sync/impact 两处共用 kb-core 的 parseCredBlob（mTLS 起 5 字段必须同口径）。 */
async function resolveAuth(
  deps: { ds: DataSource; cipher: CredentialCipher | null },
  project: ProjectEntity,
): Promise<SvnAuth | undefined> {
  if (!project.credEnc) return undefined;
  if (!deps.cipher) throw new Error('主密钥不可用，无法解密凭据（检查 KB_MASTER_KEY）');
  const plaintext = deps.cipher.decrypt({
    enc: project.credEnc,
    iv: project.credIv as string,
    tag: project.credTag as string,
  });
  const auth = parseCredBlob(plaintext);
  // 旧存储形态回退：证书曾单独存三元组（mTLS 前的 prepareCert 产物）；新写入一律进 blob，blob 优先
  if (!auth.caPem && project.hasCert && project.certEnc) {
    auth.caPem = deps.cipher.decrypt({
      enc: project.certEnc,
      iv: project.certIv as string,
      tag: project.certTag as string,
    });
  }
  await writeAudit(deps.ds, project.id, 'cred', 'ok', {
    op: 'decrypt',
    usernameMasked: project.credUsernameMasked,
    hasCert: !!auth.caPem,
    hasClientCert: !!auth.clientCertP12Base64,
  });
  return auth;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
