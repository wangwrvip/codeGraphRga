import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import {
  buildBrowseUrl,
  loadPlatformConfig,
  notifyJobId,
  parseUnifiedDiff,
  projectWorkdir,
  reviewJobId,
  toProjectRelativePath,
  type CommitImpact,
  type NotifyJobData,
  type PlatformConfig,
  type ReviewJobData,
} from '@kb/shared';
import type { SvnClient } from '@kb/svn-client';
import type { ImpactRef } from '@kb/codegraph-client';
import { computeImpact } from './compute';
import type { NodeLookup } from './node-lookup';
import { writeAudit } from '../sync/audit';

/** 通知 job 名（T7 消费）与评审 job 名（T8 消费）：载荷同为 {projectId, revisions, batchId} */
export const NOTIFY_JOB_NAME = 'notify';
export const REVIEW_JOB_NAME = 'review';

export interface ImpactDeps2 {
  ds: DataSource;
  svn: SvnClient;
  lookupFactory: (workdir: string) => NodeLookup;
  callersFactory: (workdir: string) => (s: string) => Promise<ImpactRef[]>;
  /** 下游投递面；生产按 job 名路由到 notify / review 两条队列（见 ImpactWorkerService） */
  queue: Queue<NotifyJobData | ReviewJobData>;
}

interface ProjectRow {
  id: number;
  slug: string;
  svnUrl: string;
  productSlug: string;
}

/** 一批次只准备一次的外部面（见 prepare） */
interface Prepared {
  project: ProjectRow;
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
  private readonly lookupFactory: (workdir: string) => NodeLookup;
  private readonly callersFactory: (workdir: string) => (s: string) => Promise<ImpactRef[]>;
  private readonly queue: Queue<NotifyJobData | ReviewJobData>;
  private readonly cfg: PlatformConfig;

  constructor(deps: ImpactDeps2) {
    this.ds = deps.ds;
    this.svn = deps.svn;
    this.lookupFactory = deps.lookupFactory;
    this.callersFactory = deps.callersFactory;
    this.queue = deps.queue;
    this.cfg = loadPlatformConfig(process.cwd());
  }

  /** 处理一批 revision：返回本批里 level !== 'unavailable' 的 revision 数（回执/告警口径） */
  async runBatch(projectId: number, revisions: number[], batchId: string): Promise<number> {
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
      await this.enqueueDownstream(projectId, revisions, batchId);
    }
  }

  /** 准备一次批处理的外部面：项目行 + 索引库句柄 + 调用方取数 + 定位链接生成 */
  private async prepare(projectId: number): Promise<Prepared> {
    const project = await this.loadProject(projectId);
    const workdir = projectWorkdir(this.cfg.productsRoot, project.productSlug, project.slug);
    const { productSlug, slug } = project;
    return {
      project,
      lookup: this.lookupFactory(workdir),
      callers: this.callersFactory(workdir),
      url: (loc) => buildBrowseUrl({ productSlug, projectSlug: slug, ...loc }),
    };
  }

  /** 整批标 unavailable：逐 revision 落库（单条 UPDATE 失败只忽略它自己，不影响其余 revision） */
  private async markUnavailable(projectId: number, revisions: number[], err: unknown): Promise<void> {
    const reason = String((err as Error).message).slice(0, REASON_MAX);
    console.warn(`[impact] 项目 ${projectId} 的影响面整批降级：${reason}`);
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
      // 与 change 3 的 commits diff 同口径：`svn diff -r N-1:N <项目 URL>`
      const stdout = await this.svn.diff(prep.project.svnUrl, revision - 1, revision);
      const files = parseUnifiedDiff(stdout).map((f) => ({
        ...f,
        path: toProjectRelativePath(prep.project.svnUrl, f.path),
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

  /** 末尾投递：notify 与 review 各自 try/catch + 审计，互不阻塞（一个队列挂了不该拖住另一个） */
  private async enqueueDownstream(projectId: number, revisions: number[], batchId: string): Promise<void> {
    const data = { projectId, revisions, batchId };
    const jobs: Array<{ name: string; jobId: string; kind: 'notify' | 'review' }> = [
      { name: NOTIFY_JOB_NAME, jobId: notifyJobId(projectId, batchId), kind: 'notify' },
      { name: REVIEW_JOB_NAME, jobId: reviewJobId(projectId, batchId), kind: 'review' },
    ];
    for (const j of jobs) {
      try {
        await this.queue.add(j.name, data, {
          jobId: j.jobId,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: { age: 86_400, count: 200 },
          removeOnFail: { age: 86_400 },
        });
        await writeAudit(this.ds, projectId, j.kind, 'ok', { phase: 'enqueue', batchId, jobId: j.jobId, revisions: revisions.length });
      } catch (e) {
        const message = String((e as Error).message).slice(0, REASON_MAX);
        console.error(`[impact] 项目 ${projectId} 批次 ${batchId} 投递 ${j.name} 失败：${message}`);
        try {
          await writeAudit(this.ds, projectId, j.kind, 'error', { phase: 'enqueue', batchId, jobId: j.jobId, message });
        } catch (auditErr) {
          // 审计也写不进去（多半是数据库本身的问题）时不再上抛：影响面已落库，重试只会重复这一轮
          console.error(`[impact] 投递失败审计未写入：${String(auditErr)}`);
        }
      }
    }
  }

  private async loadProject(projectId: number): Promise<ProjectRow> {
    const rows: ProjectRow[] = await this.ds.query(
      `SELECT p.id, p.slug, p.svn_url AS "svnUrl", pr.slug AS "productSlug"
         FROM projects p JOIN products pr ON pr.id = p.product_id WHERE p.id=$1`,
      [projectId],
    );
    const row = rows[0];
    if (!row) throw new Error(`项目 ${projectId} 不存在，无法计算影响面`);
    return row;
  }
}

/** NodeLookup 契约只声明两个查询方法；SqliteNodeLookup 额外持有 SQLite 句柄，需要归还（防连接泄漏） */
function closeLookup(lookup: NodeLookup): void {
  const close = (lookup as { close?: () => void }).close;
  if (typeof close === 'function') {
    try {
      close.call(lookup);
    } catch (e) {
      console.warn(`[impact] 索引库句柄关闭失败：${String(e)}`);
    }
  }
}
