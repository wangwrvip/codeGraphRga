import 'reflect-metadata';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { createRequire } from 'node:module';
import bcrypt from 'bcryptjs';
import { Queue, Worker, type Job } from 'bullmq';
import Redis from 'ioredis';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import type { LlmClient } from '@kb/llm-client';
import {
  HOOK_WAKE_KEY_PREFIX,
  QUEUE_AI_REVIEW,
  QUEUE_IMPACT,
  QUEUE_NOTIFY,
  QUEUE_REVIEW,
  QUEUE_REVIEW_TIMEOUT,
  QUEUE_WATCH,
  SVN_TIMEOUT_MS,
  createCredentialCipher,
  impactJobId,
  loadPlatformConfig,
  loadRepoEnv,
  projectWorkdir,
  reviewTimeoutJobId,
  type AIReviewer,
  type AiReviewJobData,
  type ChannelKind,
  type CommitImpact,
  type CredentialCipher,
  type ImpactJobData,
  type NotifierChannel,
  type NotifyJobData,
  type RenderedMessage,
  type ReviewJobData,
  type ReviewTimeoutJobData,
  type WatchJobData,
} from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { CliCodegraphClient, CodegraphQueryClient } from '@kb/codegraph-client';
import { AppModule } from '../../api/src/app.module';
import { DATA_SOURCE } from '../../api/src/bootstrap/data-source.provider';
import { PgSessionStore } from '../../api/src/auth/pg-session.store';
import { ReviewQueues } from '../../api/src/reviews/reviews.module';
import { SvnSyncProcessor } from '../src/sync/svn-sync.processor';
import { WatchProcessor, dispatchWatchJob } from '../src/watch/watch.processor';
import { WatchWorkerService } from '../src/watch/watch-worker.service';
import { ImpactProcessor } from '../src/impact/impact.processor';
import { dispatchImpactBatch } from '../src/impact/impact-worker.service';
import { SqliteNodeLookup } from '../src/impact/node-lookup';
import { NotifyProcessor, dispatchNotifyJob } from '../src/notify/notify.processor';
import { ReviewProcessor } from '../src/review/review.processor';
import { TimeoutProcessor } from '../src/review/timeout.processor';
import { dispatchReviewJob, dispatchTimeoutJob } from '../src/review/review-worker.service';
import { AiReviewProcessor, type AiReviewDeps } from '../src/ai/ai-review.processor';
import { dispatchAiReviewJob } from '../src/ai/ai-review-worker.service';
import { EngineRegistry, type EngineNotifier } from '../src/ai/engine-registry';
import { createContextProvider } from '../src/ai/context-provider';
import { createDiffLoader } from '../src/ai/ai-review-worker.service';
import { llmFromConfig } from '../src/notify/summary';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

process.env.KB_PG_DB ||= 'kb_test';
const root = execSync('git rev-parse --show-toplevel').toString().trim();
// 收集期就要知道 LLM 端点是否可用（`it.skipIf` 在收集时求值，晚于 beforeAll）：
// 这里先把仓库根 `.env` 灌进 process.env，与 loadPlatformConfig 内部用的是同一个加载器。
loadRepoEnv(root);
/** 真实 llm-rag 段的前置条件：配了端点才跑；没配就整段跳过（设计 §10：LLM 可用性不是验收依据） */
const LLM_READY = Boolean(process.env.KB_LLM_BASE_URL);

/**
 * `express-session` 只装在 `apps/api`（本用例所属的 worker 包没有它），裸 import 会被
 * vite 从本文件的目录开始解析而失败。这里按 api 包的解析根去 require 它——同 `node-lookup.ts`
 * 用 `createRequire` 加载 `node:sqlite` 的理由一致：**不新增依赖**，也不为测试改打包配置。
 */
const apiRequire = createRequire(join(root, 'apps/api/package.json'));
type SessionMiddleware = (req: unknown, res: unknown, next: (err?: unknown) => void) => void;
const session = apiRequire('express-session') as (opts: Record<string, unknown>) => SessionMiddleware;

/** 影响半径深度：与生产 ImpactWorkerService 的 IMPACT_DEPTH 同值（d=2 已是传递闭包） */
const IMPACT_DEPTH = 2;
/** 等待真实队列链路收口的上限（svn + 真实 codegraph + 队列）：比单测默认 60s 宽松 */
const WAIT_MS = 180_000;

const PRODUCT_SLUG = 'it-t20-p';
const PROJECT_SLUG = 'it-t20-main';
const BAD_PROJECT_SLUG = 'it-t20-bad';
/** 所有夹具用户共用同一个口令（bcrypt 成本 4，够快） */
const PW = 'pw-t20';
const HOOK_TOKEN = 'it-t20-hook-token-0123456789';

const users = {
  admin: 'it-t20-admin',
  rvb: 'it-t20-rvb', // 项目默认评审人
  rd: 'it-t20-rd', // driver/** 规则指定的评审人
  ra: 'it-t20-ra', // app/** 规则指定的评审人（本文件里永不命中，用于证明「未命中即回落」）
  u1: 'it-t20-u1', // 订阅整个项目
  u2: 'it-t20-u2', // 只订阅 src/other/**
  u3: 'it-t20-u3', // 只订阅 src/util.c（正例：存在就该收到）
  author: 'it-t20-author', // commits.author 能映射到平台的提交人
} as const;

/** 提交到 svn 的源文件内容：行号是断言的一部分（impact 行区间命中符号），勿随手改行 */
const SRC: Record<string, string> = {
  'src/util.c': [
    '#include <stdio.h>',
    '',
    '/* 计算两数之和 */',
    'int util_add(int a, int b)',
    '{',
    '    return a + b;',
    '}',
    '',
    'int util_unused(int a)',
    '{',
    '    return a * 2;',
    '}',
    '',
  ].join('\n'),
  'src/main.c': [
    '#include <stdio.h>',
    '',
    'int util_add(int a, int b);',
    'int target_fn(int a);',
    '',
    'int main(void)',
    '{',
    '    int s = util_add(1, 2);',
    '    printf("%d\\n", s);',
    '    return target_fn(s);',
    '}',
    '',
  ].join('\n'),
  // 影响面用例的专用目标：它的改动范围自包含（只动这一个函数体），
  // 不像 src/util.c 那样被多条用例反复改（行号漂移会把 import 节点也卷进符号列表）
  'src/target.c': [
    '#include <stdio.h>',
    '',
    '/* 目标函数 */',
    'int target_fn(int a)',
    '{',
    '    return a + 1;',
    '}',
    '',
  ].join('\n'),
  'src/other/keep.c': ['#include <stdio.h>', '', 'int other_keep(void)', '{', '    return 1;', '}', ''].join('\n'),
  'driver/engine.c': ['#include <stdio.h>', '', '/* 引擎启动 */', 'int engine_start(void)', '{', '    return 0;', '}', ''].join('\n'),
  'app/video/player.c': ['#include <stdio.h>', '', 'int player_play(void)', '{', '    return 0;', '}', ''].join('\n'),
  // 5 个杂项文件也进**基线导入**：每条用例只改自己用到的文件，用例之间不互相依赖
  // （否则「只跑某一条用例」会因为上游用例没建过这些文件而失败）
  'misc/f1.c': ['int misc_f1(void)', '{', '    return 1;', '}', ''].join('\n'),
  'misc/f2.c': ['int misc_f2(void)', '{', '    return 2;', '}', ''].join('\n'),
  'misc/f3.c': ['int misc_f3(void)', '{', '    return 3;', '}', ''].join('\n'),
  'misc/f4.c': ['int misc_f4(void)', '{', '    return 4;', '}', ''].join('\n'),
  'misc/f5.c': ['int misc_f5(void)', '{', '    return 5;', '}', ''].join('\n'),
};

/** 杂项文件的新内容（只改返回值，保持行数不变） */
const miscBody = (i: number, v: number): string => `int misc_f${i}(void)\n{\n    return ${v};\n}\n`;

/** 覆盖 src/util.c 的一个无害改动（只动注释行，不改变行号）：用于「有提交但影响面不是重点」的批次 */
const touchUtilComment = (v: string): string => SRC['src/util.c'].replace('/* 计算两数之和 */', `/* 计算两数之和 ${v} */`);
/**
 * 覆盖 src/util.c 的**函数体内新增一行**：让 diff 的新行区间落在 util_add(4-7) 内 → 符号级影响面。
 * `marker` 让不同用例写出**不同字节**的内容：svn 对「与已提交版本完全相同」的改动不产生新 revision，
 * 两条用例若生成同一份内容，后一条会拿到「上一次的 revision」，表现为等一条早已被 beforeEach 删掉的评审。
 */
const insertIntoUtilAdd = (marker = 'add'): string =>
  SRC['src/util.c'].replace('    return a + b;', `    printf("${marker}\\n");\n    return a + b;`);
/** 覆盖 src/target.c：函数体内新增一行（新行区间落在 target_fn(4-7) 内 → 符号级影响面） */
const insertIntoTarget = (): string =>
  SRC['src/target.c'].replace('    return a + 1;', '    printf("target\\n");\n    return a + 1;');

/** 覆盖 src/util.c：插入一处明显缺陷（空指针解引用），供真实 LLM 初审产出意见 */
const buggyUtil = (): string => SRC['src/util.c'].replace('    return a + b;', '    int *p = NULL;\n    return *p + a + b;');

/** 站内信行（断言「谁收到了什么」） */
interface InboxRow {
  id: number;
  user_id: number;
  title: string;
  body: string;
  link: string | null;
  level: string;
  read_at: string | null;
}

/**
 * 全链路集成（T20）：一条用例串起 T3–T19 的全部产物。
 *
 * 骨架与其它集成用例同构：真实 svnadmin 临时仓库 + 真实 PG(kb_test) + 真实 Redis + 真实 codegraph
 * 索引（`CliCodegraphClient.init/index` 落在临时 workdir 上；`products/` 只读铁律不变）。
 * 队列一律落 **db13**（db0 住着本机 dev 栈的消费者，见 ④ 的说明），api 侧的生产者队列被覆盖成
 * 同一批实例，因此「api 投递 → worker 消费」这条跨模块链路在同一个 db 上真的接通。
 *
 * 装配方式与生产同构（照 watch.int.spec / review.int.spec 的既有模式）：**真的起 6 个 BullMQ
 * Worker**（watch / impact / notify / review / review-timeout / ai-review），用生产的分派函数
 * 消费生产载荷；`notify` 的 `channelsOf` 是唯一被替换的面（fake 渠道记录 send 次数），
 * 渠道实现本身已由 notify 侧用例覆盖。
 *
 * api 侧用**真实 AppModule + 真实 HTTP**（hook 端点 / 权限矩阵 / 行级评论 / 结果回流），
 * 因此「hook 唤醒」与「评审结果通知提交人」都是真的跨进程（api → Redis → worker）。
 */
d('全链路集成：提交 → 影响面 → 一条聚合通知 → 评审闭环 → 超时提醒 → AI 初审（真实 llm-rag + 降级）', () => {
  let ds: DataSource;
  let cfg: ReturnType<typeof loadPlatformConfig>;
  let cipher: CredentialCipher;
  let productsRoot: string;
  let tmpRepo: string;
  /** 临时仓库目录（`svnlook youngest` 要的是仓库路径，不是 URL） */
  let repoDir: string;
  let co: string;
  let repoUrl: string;
  let workdir: string;
  let dbPath: string;
  let projectId: number;
  let badProjectId: number;
  let conn: { host: string; port: number; db: number };

  let app: INestApplication;
  let apiPort = 0;
  let redis: Redis;

  let watchQueue: Queue<WatchJobData>;
  let impactQueue: Queue<ImpactJobData>;
  let notifyQueue: Queue<NotifyJobData>;
  let reviewQueue: Queue<ReviewJobData>;
  let timeoutQueue: Queue<ReviewTimeoutJobData>;
  let aiQueue: Queue<AiReviewJobData>;
  let workers: Worker[] = [];

  let watchProcessor: WatchProcessor;
  let timeoutProcessor: TimeoutProcessor;

  /** fake 渠道记录的全部 send 调用（按地址过滤断言「谁被推送了」） */
  let sent: Array<{ address: string; msg: RenderedMessage }>;

  const idOf: Record<string, number> = {};
  const cookies: Record<string, string> = {};

  // —— 断言用的小工具 ——

  const until = async (cond: () => Promise<boolean>, ms = WAIT_MS): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (await cond()) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  };

  const inboxOf = async (userId: number): Promise<InboxRow[]> =>
    (await ds.query(
      `SELECT id, user_id, title, body, link, level, read_at FROM notifications WHERE user_id=$1 ORDER BY id`,
      [userId],
    )) as InboxRow[];

  /** 本项目全部收件人的站内信（顺序 = 写入顺序） */
  const inboxAll = async (): Promise<InboxRow[]> =>
    (await ds.query(
      `SELECT id, user_id, title, body, link, level FROM notifications WHERE user_id = ANY($1) ORDER BY id`,
      [Object.values(idOf)],
    )) as InboxRow[];

  const sentTo = (address: string): Array<{ address: string; msg: RenderedMessage }> => sent.filter((s) => s.address === address);

  const auditRows = async (kind?: string): Promise<Array<{ kind: string; status: string; detail: Record<string, unknown> }>> =>
    (await ds.query(
      kind
        ? `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 AND kind=$2 ORDER BY id`
        : `SELECT kind, status, detail FROM sync_events WHERE project_id=$1 ORDER BY id`,
      kind ? [projectId, kind] : [projectId],
    )) as never;

  /**
   * notify 侧 `runBatch` 写的那条审计。
   *
   * 必须按 `phase` 区分：impact 处理器的**投递**审计也是 `kind='notify'` 且同样带 batchId
   * （detail.phase='enqueue'），只按 batchId 找会先撞上它，断言就会拿错行。
   */
  const notifyAuditOf = async (batchId: string): Promise<Record<string, unknown> | undefined> =>
    (await auditRows('notify')).find((a) => a.detail.batchId === batchId && a.detail.phase === undefined)?.detail;

  const commitsOf = async (): Promise<Array<{ revision: number; author: string; changed_files: string[]; impact: CommitImpact | null }>> =>
    (await ds.query(`SELECT revision, author, changed_files, impact FROM commits WHERE project_id=$1 ORDER BY revision`, [
      projectId,
    ])) as never;

  const impactOf = async (revision: number): Promise<CommitImpact> =>
    (await ds.query(`SELECT impact FROM commits WHERE project_id=$1 AND revision=$2`, [projectId, revision]))[0].impact;

  const reviewsOf = async (): Promise<Array<Record<string, unknown>>> =>
    (await ds.query(`SELECT * FROM reviews WHERE project_id=$1 ORDER BY revision`, [projectId])) as never;

  const reviewOf = async (revision: number): Promise<Record<string, unknown> | undefined> =>
    (await ds.query(`SELECT * FROM reviews WHERE project_id=$1 AND revision=$2`, [projectId, revision]))[0];

  const projectRow = async (): Promise<Record<string, unknown>> =>
    (await ds.query(`SELECT * FROM projects WHERE id=$1`, [projectId]))[0];

  const commentsOf = async (reviewId: number): Promise<Array<Record<string, unknown>>> =>
    (await ds.query(
      `SELECT id, path, line, body, author_id, source, engine FROM review_comments WHERE review_id=$1 ORDER BY id`,
      [reviewId],
    )) as never;

  // —— svn 夹具操作 ——

  /**
   * 仓库当前 youngest（= 刚提交出来的那一笔；本文件是它唯一的提交者）。
   *
   * 必须问**仓库**而不是工作副本：`svn info --show-item revision <wc>` 报的是工作副本根目录
   * **自己**的修订，本夹具的提交都发生在子目录里，该值恒为 1（实测），会把「刚提交的 revision」
   * 全算成 1 —— 断言里就会出现「评审 r1 未创建」这种假失败。
   */
  const headRev = (): number => Number(execSync(`svnlook youngest "${repoDir}"`).toString().trim());

  /**
   * 提交后必须**真的**产生一笔新 revision，否则立刻抛错。
   *
   * svn 对「内容与已提交版本完全相同」的改动会 commit 出一笔空提交（exit 0、不变更任何东西）：
   * 夹具若两条用例生成同一份内容，后一条会拿到「上一次的 revision」，随后去等一条早被
   * `beforeEach` 删掉的评审——表现为静默挂满 180s 再以一个看不懂的断言失败收场。这里当场说清楚。
   */
  const assertNewRevision = (before: number): number => {
    const after = headRev();
    if (after <= before) throw new Error(`夹具未产生新 revision（head 仍是 ${after}）：改动内容与已提交版本相同？`);
    return after;
  };

  /** 改一个已版本化的文件并提交（一笔新的 revision），返回新 revision 号 */
  const modifyFile = async (rel: string, content: string, msg: string): Promise<number> => {
    const before = headRev();
    await writeFile(join(co, rel), content);
    execSync(`svn commit -q -m "${msg}" "${co}"`, { stdio: 'ignore' });
    return assertNewRevision(before);
  };

  /** 新增一个文件并提交，返回新 revision 号 */
  const addFile = async (rel: string, content: string, msg: string): Promise<number> => {
    const before = headRev();
    const full = join(co, rel);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content);
    execSync(`svn add --parents --quiet "${full}"`, { stdio: 'ignore' });
    execSync(`svn commit -q -m "${msg}" "${co}"`, { stdio: 'ignore' });
    return assertNewRevision(before);
  };

  // —— 链路驱动 ——

  /** 跑一轮轮询（与调度器跑的是同一个入口），返回本轮结果 */
  const poll = async (): Promise<unknown> => watchProcessor.runProjectWatch(projectId);

  /** 等某个 revision 的评审行出现（评审链路是另一条队列上的异步后半程） */
  const waitReview = async (revision: number): Promise<Record<string, unknown>> => {
    const ok = await until(async () => (await reviewOf(revision)) !== undefined);
    expect(ok, `评审 r${revision} 未在时限内创建`).toBe(true);
    return (await reviewOf(revision)) as Record<string, unknown>;
  };

  /** 等站内信条数（通知/评审/告警都异步落库） */
  const waitInboxCount = async (userId: number, n: number, ms = WAIT_MS): Promise<InboxRow[]> => {
    await until(async () => (await inboxOf(userId)).length >= n, ms);
    return inboxOf(userId);
  };

  /**
   * 等 impact 落库。
   *
   * impact → notify/review 是同一条队列链上的两步（impact 处理器在自己的 finally 里投递下游），
   * 所以 poll() 一返回就去读 `commits.impact` 是**读不到的**（那时任务还在队列里）。
   */
  const waitImpact = async (revision: number, ms = WAIT_MS): Promise<CommitImpact> => {
    const ok = await until(async () => (await impactOf(revision)) !== null, ms);
    expect(ok, `r${revision} 的 impact 未在时限内落库`).toBe(true);
    return impactOf(revision);
  };

  /** 等某地址上的推送次数 */
  const waitSent = async (address: string, n: number, ms = WAIT_MS): Promise<number> => {
    await until(async () => sentTo(address).length >= n, ms);
    return sentTo(address).length;
  };

  const setProject = async (patch: {
    autoReview?: boolean;
    defaultReviewerIds?: number[] | null;
    timeoutHours?: number | null;
    escalateHours?: number | null;
    aiEnabled?: boolean;
    aiEngine?: string;
    quietHours?: { from: string; to: string; tz: string } | null;
  }): Promise<void> => {
    await ds.query(
      `UPDATE projects SET auto_review=$2, default_reviewer_ids=$3, review_timeout_hours=$4, review_escalate_hours=$5,
                           ai_review_enabled=$6, ai_engine=$7, quiet_hours=$8
       WHERE id=$1`,
      [
        projectId,
        patch.autoReview ?? true,
        patch.defaultReviewerIds === undefined ? [idOf.rvb] : patch.defaultReviewerIds,
        patch.timeoutHours === undefined ? null : patch.timeoutHours,
        patch.escalateHours === undefined ? null : patch.escalateHours,
        patch.aiEnabled ?? false,
        patch.aiEngine ?? 'llm-rag',
        patch.quietHours === undefined ? null : patch.quietHours === null ? null : JSON.stringify(patch.quietHours),
      ],
    );
  };

  /** 把「现在」包进一个静默区间（同一时区内取 now±1h，跨零点由 isQuietAt 自己处理） */
  const quietAroundNow = (): { from: string; to: string; tz: string } => {
    const hhmm = (offsetMin: number): string => {
      const t = new Date(Date.now() + offsetMin * 60_000);
      return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`;
    };
    return { from: hhmm(-60), to: hhmm(60), tz: 'UTC' };
  };

  // —— api 侧调用（真实 HTTP；不引入 supertest：worker 包没有该依赖） ——

  interface HttpResult {
    status: number;
    body: unknown;
    setCookie: string[];
  }

  const call = (
    method: string,
    path: string,
    opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<HttpResult> =>
    new Promise((resolve, reject) => {
      const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: apiPort,
          method,
          path,
          headers: {
            ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
            ...(opts.cookie ? { cookie: opts.cookie } : {}),
            ...opts.headers,
          },
        },
        (res) => {
          let text = '';
          res.on('data', (c) => (text += String(c)));
          res.on('end', () => {
            let body: unknown = text;
            try {
              body = JSON.parse(text);
            } catch {
              /* 非 JSON 响应按原文返回 */
            }
            resolve({ status: res.statusCode ?? 0, body, setCookie: (res.headers['set-cookie'] ?? []) as string[] });
          });
        },
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });

  const transition = (reviewId: number, to: string, cookie?: string): Promise<HttpResult> =>
    call('POST', `/reviews/${reviewId}/transition`, { cookie, body: { to } });

  // —— AI 初审的两条到达路径 ——

  /** 真实引擎注册表（llm-rag 真的打 KB_LLM_BASE_URL；上下文走真实 codegraph node 查询） */
  const realRegistry = (workdirOfProject: string): EngineRegistry =>
    new EngineRegistry({
      workdir: workdirOfProject,
      llm: llmFromConfig(cfg),
      contextProvider: createContextProvider({ ds }),
      contextBudget: cfg.ai.contextBudget,
      diffBudget: cfg.ai.diffBudget,
      impactBudget: cfg.ai.impactBudget,
      outputBudgetTokens: cfg.ai.outputBudgetTokens,
      requestTimeoutMs: cfg.ai.requestTimeoutMs,
      projectId,
      ds,
      notify: notifyProcessor as unknown as EngineNotifier,
      binary: cfg.claude.binary,
    });

  const aiDeps = (over: Partial<AiReviewDeps> = {}): AiReviewDeps => ({
    ds,
    engines: () => realRegistry(workdir),
    contextProvider: (input, wd) => createContextProvider({ ds })(input, wd),
    loadDiff: createDiffLoader({ ds, svn: new SvnClient(), cipher }),
    notify: notifyProcessor as unknown as EngineNotifier,
    ...over,
  });

  /** 失败降级用的引擎替身：声称自己健康，但一调用就炸 */
  const throwingRegistry = (message: string): EngineRegistry =>
    ({
      probe: async () => ({ ok: true, fallback: false }),
      get: () =>
        ({
          engine: 'llm-rag',
          health: async () => true,
          review: async () => {
            throw new Error(message);
          },
        }) as unknown as AIReviewer,
    }) as unknown as EngineRegistry;

  /**
   * 降级路径的**一次性**处理器（每次新建 ⇒ 进程内告警去重闸是干净的）。
   * 返回处理结果，供断言 `ai_state='unavailable'` 与 `findings=0`。
   */
  const runAiWithFailingEngine = async (reviewId: number, message: string): Promise<{ state: string; findings: number }> =>
    new AiReviewProcessor(aiDeps({ engines: () => throwingRegistry(message) })).run(reviewId);

  let notifyProcessor: NotifyProcessor;

  beforeAll(async () => {
    // ① 临时 svn 仓库：与 FGV100 同形——svn_url 是仓库里的一个子目录（项目段），
    //    因此 `svn log` 给出的路径带仓库根前缀（`/trunk/...`），这正是生产形态。
    tmpRepo = await mkdtemp(join(tmpdir(), 'kb-it-t20-svn-'));
    repoDir = join(tmpRepo, 'repo');
    execSync(`svnadmin create "${repoDir}"`);
    const seed = join(tmpRepo, 'seed');
    for (const [rel, content] of Object.entries(SRC)) {
      await mkdir(join(seed, rel, '..'), { recursive: true });
      await writeFile(join(seed, rel), content);
    }
    execSync(`svn import -q -m "r1 初始导入" "${seed}" "file://${repoDir}/trunk"`, { stdio: 'ignore' });
    co = join(tmpRepo, 'co');
    execSync(`svn checkout -q "file://${repoDir}/trunk" "${co}"`, { stdio: 'ignore' });
    repoUrl = `file://${repoDir}/trunk`;

    // ② 工作副本根：一律落 tmpdir（products/ 只读铁律）
    productsRoot = await mkdtemp(join(tmpdir(), 'kb-it-t20-products-'));
    process.env.KB_PRODUCTS_ROOT = productsRoot;
    workdir = projectWorkdir(productsRoot, PRODUCT_SLUG, PROJECT_SLUG);
    dbPath = join(workdir, '.codegraph', 'codegraph.db');
    process.env.KB_MASTER_KEY ||= Buffer.alloc(32, 20).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-t20-secret';

    cfg = loadPlatformConfig(root);
    cipher = createCredentialCipher(cfg.masterKey as string);
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    // ③ PG 夹具：产品 / 主项目 / 坏项目 / 用户 / 订阅 / 渠道偏好
    await ds.query(`INSERT INTO products (slug, name) VALUES ($1,'T20 全链路产品') ON CONFLICT (slug) DO NOTHING`, [
      PRODUCT_SLUG,
    ]);
    await ds.query(`DELETE FROM projects WHERE slug IN ($1,$2)`, [PROJECT_SLUG, BAD_PROJECT_SLUG]);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status)
       SELECT id, $1, 'T20 主项目', $2, 'creating' FROM products WHERE slug=$3`,
      [PROJECT_SLUG, repoUrl, PRODUCT_SLUG],
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug=$1`, [PROJECT_SLUG]))[0].id;
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status)
       SELECT id, $1, 'T20 坏项目', $2, 'creating' FROM products WHERE slug=$3`,
      [BAD_PROJECT_SLUG, `file://${tmpRepo}/nope`, PRODUCT_SLUG],
    );
    badProjectId = (await ds.query(`SELECT id FROM projects WHERE slug=$1`, [BAD_PROJECT_SLUG]))[0].id;

    const hash = await bcrypt.hash(PW, 4);
    for (const [key, username] of Object.entries(users)) {
      await ds.query(
        `INSERT INTO users (username, password_hash, role) VALUES ($1,$2,$3)
         ON CONFLICT (username) DO UPDATE SET password_hash=EXCLUDED.password_hash, role=EXCLUDED.role`,
        [username, hash, username === users.admin ? 'admin' : 'user'],
      );
      // 按短名索引（idOf.u1 / idOf.rd …），便于断言里直接引用角色
      idOf[key] = (await ds.query(`SELECT id FROM users WHERE username=$1`, [username]))[0].id;
    }

    // group-project-access：经 HTTP 打项目级路由的操作 user 要在名单内——
    // rvb（权限矩阵/结果回流的指派流转）与 rd（权限矩阵多票共识的末票人，断言 200 需先过项目可见性）
    // 与 u1（影响面详情、行级评论、非指派人 403 的操作者）；
    // 进名单后守卫放行，内层「仅被指派评审人可操作」等原语义恢复（admin 不受名单限制）
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username IN ($2, $3, $4) ON CONFLICT DO NOTHING`,
      [projectId, users.rvb, users.rd, users.u1],
    );

    // 订阅：u1 = 整个项目；u2 = 只订阅 src/other/**；u3 = 只订阅 src/util.c（正例）
    await ds.query(`DELETE FROM subscriptions WHERE user_id = ANY($1)`, [Object.values(idOf)]);
    await ds.query(
      `INSERT INTO subscriptions (user_id, project_id, path_pattern) VALUES ($1,$2,''), ($3,$2,'src/other/**'), ($4,$2,'src/util.c')`,
      [idOf.u1, projectId, idOf.u2, idOf.u3],
    );
    // 渠道偏好：订阅者与 admin 有企微地址（可观察推送）；评审人**故意不配**地址
    // —— 这样「评审人收到指派通知」不会污染「推送次数」的断言。
    await ds.query(`DELETE FROM user_notify_prefs WHERE user_id = ANY($1)`, [Object.values(idOf)]);
    for (const key of ['u1', 'u2', 'u3', 'admin'] as const) {
      await ds.query(`INSERT INTO user_notify_prefs (user_id, kind, address) VALUES ($1,'wecom',$2)`, [
        idOf[key],
        `${users[key]}-wecom`,
      ]);
    }

    // hook token：api 加密 / worker 不解密（端点自己解），密文三元组与 hooks.int.spec 同款
    const triple = cipher.encrypt(HOOK_TOKEN);
    await ds.query(
      `UPDATE projects SET hook_token_enc=$2, hook_token_iv=$3, hook_token_tag=$4, hook_token_masked=$5 WHERE id=$1`,
      [projectId, triple.enc, triple.iv, triple.tag, 'it-t2***89'],
    );

    await setProject({});

    // ④ Redis / 队列 / worker
    //
    // **队列一律落 db13，不落默认 db0**：db0 上住着本机 dev 栈（`pnpm dev:worker` 起的
    // `apps/worker/dist/main`）的消费者，它会把这些队列里的 job 抢走并用自己的库（`kb` 而非
    // `kb_test`）执行——现象是「job 被消费了、但本项目的 commits/reviews 一行都没写」。
    // 与其它集成用例用 db14/15 的理由完全相同（本仓既有纪律：只从非默认 db 消费）。
    //
    // 唤醒键是**唯一留在 db0 的**：api 的 HooksController 自建 Redis 客户端（无 db 选项）写它，
    // 本进程必须去同一个 db 读；由此带来的「dev worker 的扫描器可能抢走键」在用例 1 里显式处置。
    conn = { host: cfg.redis.host, port: cfg.redis.port, db: 13 };
    redis = new Redis(conn.port, conn.host, { db: 0, maxRetriesPerRequest: 1, enableOfflineQueue: false });
    redis.on('error', () => undefined); // Redis 抖动不该打挂测试进程
    if (redis.status !== 'ready') {
      await new Promise<void>((resolve, reject) => {
        redis.once('ready', () => resolve());
        redis.once('error', (e: Error) => reject(e));
      });
    }
    await redis.del(`${HOOK_WAKE_KEY_PREFIX}${projectId}`); // 上一轮可能留下的唤醒键

    watchQueue = new Queue(QUEUE_WATCH, { connection: conn });
    impactQueue = new Queue(QUEUE_IMPACT, { connection: conn });
    notifyQueue = new Queue(QUEUE_NOTIFY, { connection: conn });
    reviewQueue = new Queue(QUEUE_REVIEW, { connection: conn });
    timeoutQueue = new Queue(QUEUE_REVIEW_TIMEOUT, { connection: conn });
    aiQueue = new Queue(QUEUE_AI_REVIEW, { connection: conn });
    await Promise.all([watchQueue, impactQueue, notifyQueue, reviewQueue, timeoutQueue, aiQueue].map((q) => q.waitUntilReady()));
    await drainAllQueues();

    const svn = new SvnClient({ timeoutMs: 60_000 });
    const sync = new SvnSyncProcessor(ds, cipher, svn, new CliCodegraphClient(), productsRoot);
    watchProcessor = new WatchProcessor({ ds, svn, sync, queue: impactQueue, watchQueue, redis, cfg });

    const query = new CodegraphQueryClient();
    const impactProcessor = new ImpactProcessor({
      ds,
      svn,
      cipher,
      lookupFactory: (dir) => new SqliteNodeLookup(join(dir, '.codegraph', 'codegraph.db')),
      // 调用方是**真实** codegraph 查询（与生产同源），不是替身：本用例要证明真链路可用
      callersFactory: (dir) => (symbol) => query.impact(dir, symbol, { depth: IMPACT_DEPTH }),
      queue: {
        add: async (name: string, data: unknown, opts?: unknown) => {
          const target = name === 'notify' ? notifyQueue : reviewQueue;
          return target.add(name, data as never, opts as never);
        },
        // D2：处理器入队前要查同 jobId 的既有 job —— 与生产的下游路由器同款按 jobId 前缀分流
        getJob: async (jobId: string) => {
          const target = jobId.startsWith('notify:') ? notifyQueue : reviewQueue;
          return target.getJob(jobId);
        },
      } as unknown as Queue<NotifyJobData | ReviewJobData>,
    });

    sent = [];
    const send = vi.fn(async (target: { address: string }, msg: RenderedMessage) => {
      sent.push({ address: target.address, msg });
    });
    const fakeChannel = { kind: 'wecom' as ChannelKind, verifyConfig: () => null, send } as unknown as NotifierChannel;
    notifyProcessor = new NotifyProcessor({
      ds,
      channelsOf: async () => new Map<ChannelKind, NotifierChannel>([['wecom', fakeChannel]]),
      llm: null, // 摘要开关本用例不开（LLM 预算留给 AI 初审）
    });

    const reviewProcessor = new ReviewProcessor({
      ds,
      notify: notifyProcessor,
      timeoutQueue,
      aiQueue, // T19 起生产就是真队列：建完评审即投 AI 初审
    });
    timeoutProcessor = new TimeoutProcessor({ ds, notify: notifyProcessor });
    const aiProcessor = new AiReviewProcessor(aiDeps());

    workers = [
      new Worker(QUEUE_WATCH, (job) => dispatchWatchJob(watchProcessor, job), {
        connection: conn,
        concurrency: 1,
        lockDuration: SVN_TIMEOUT_MS + 60_000,
      }),
      new Worker(
        QUEUE_IMPACT,
        // 与生产同款入口：attemptsMade 要传进下游投递决策（自动重试遇到已 completed 的下游不得重投）
        (job: Job<ImpactJobData>) => dispatchImpactBatch(impactProcessor, job),
        { connection: conn, concurrency: 1, lockDuration: SVN_TIMEOUT_MS * 2 },
      ),
      new Worker(QUEUE_NOTIFY, (job) => dispatchNotifyJob(notifyProcessor, job), { connection: conn, concurrency: 1 }),
      new Worker(QUEUE_REVIEW, (job) => dispatchReviewJob(reviewProcessor, job), { connection: conn, concurrency: 1 }),
      new Worker(QUEUE_REVIEW_TIMEOUT, (job) => dispatchTimeoutJob(timeoutProcessor, job), { connection: conn, concurrency: 1 }),
      // AI 初审可能等分钟级外部推理：锁窗口与生产一致，否则长任务会被判 stalled 而重跑（重复烧钱）
      new Worker(QUEUE_AI_REVIEW, (job) => dispatchAiReviewJob(aiProcessor, job), {
        connection: conn,
        concurrency: 1,
        lockDuration: 15 * 60_000,
      }),
    ];
    for (const w of workers) {
      w.on('error', () => undefined);
      await w.waitUntilReady();
    }

    // ⑤ api：真实 AppModule + 真实 HTTP（hook 端点 / 权限矩阵 / 评论 / 结果回流）
    //
    // **必须覆盖 `ReviewQueues`**：api 侧那两条生产者队列（结果回流 → QUEUE_NOTIFY、终态取消 →
    // QUEUE_REVIEW_TIMEOUT）是模块内部按 `cfg.redis`（= db0）自建的，不覆盖的话 api 投出去的
    // job 会落进 db0，而本用例的消费者在 db13（原因见 ④）——结果回流那条断言就会永远等不到。
    // 覆盖成同一批 Queue 实例后，api 与 worker 走的是同一个 db，链路才真的接上。
    const { Test } = apiRequire('@nestjs/testing') as {
      Test: {
        createTestingModule(meta: { imports: unknown[] }): {
          overrideProvider(token: unknown): { useValue(v: unknown): { compile(): Promise<{ createNestApplication(opts?: unknown): INestApplication }> } };
        };
      };
    };
    app = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ReviewQueues)
      .useValue({ timeout: timeoutQueue, notify: notifyQueue, onModuleDestroy: async () => undefined })
      .compile()
      .then((m) => m.createNestApplication({ logger: false }));
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(
      session({
        name: 'kbsid',
        secret: process.env.KB_SESSION_SECRET as string,
        resave: false,
        saveUninitialized: false,
        rolling: true,
        store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)),
        cookie: { httpOnly: true, sameSite: 'lax', maxAge: 3600_000 },
      }),
    );
    await app.listen(0);
    apiPort = (app.getHttpServer().address() as AddressInfo).port;
    for (const u of [users.admin, users.rvb, users.rd, users.u1]) {
      const res = await call('POST', '/auth/login', { body: { username: u, password: PW } });
      expect(res.status, `登录失败：${u}`).toBe(200); // 登录是 @HttpCode(200)，不是 POST 默认的 201
      cookies[u] = res.setCookie[0].split(';')[0];
    }

    // ⑥ 首轮：checkout（含**一次**真实 codegraph init + index）→ 基线游标，不产生批次
    const first = (await poll()) as { revisions: number[] };
    expect(first.revisions).toEqual([]); // 首轮只立基线：整段历史都不是「新提交」
    expect(existsSync(dbPath), `codegraph 索引未建立：${dbPath}`).toBe(true);
  }, 900_000);

  const drainAllQueues = async (): Promise<void> => {
    for (const q of [watchQueue, impactQueue, notifyQueue, reviewQueue, timeoutQueue, aiQueue]) {
      if (!q) continue;
      for (const j of await q.getJobs(['delayed', 'waiting', 'active', 'completed', 'failed']).catch(() => [])) {
        await j.remove().catch(() => undefined);
      }
    }
  };

  afterAll(async () => {
    for (const w of workers) await w?.close().catch(() => undefined);
    await drainAllQueues().catch(() => undefined);
    await Promise.all(
      [watchQueue, impactQueue, notifyQueue, reviewQueue, timeoutQueue, aiQueue]
        .filter(Boolean)
        .map((q) => q.close().catch(() => undefined)),
    );
    // 只删本项目的唤醒键：db0 的同一命名空间下还住着 dev 栈正在用的项目键
    await redis?.del(`${HOOK_WAKE_KEY_PREFIX}${projectId}`).catch(() => undefined);
    await redis?.quit().catch(() => undefined);
    await app?.close().catch(() => undefined);
    if (ds) {
      // notifications.project_id 是 ON DELETE SET NULL：删项目不会带走站内信，必须显式清
      await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [Object.values(idOf)]).catch(() => undefined);
      await ds
        .query(`DELETE FROM sync_events WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-t20-%')`)
        .catch(() => undefined);
      await ds.query(`DELETE FROM commits WHERE project_id IN (SELECT id FROM projects WHERE slug LIKE 'it-t20-%')`).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug LIKE 'it-t20-%'`).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username LIKE 'it-t20-%'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
    if (tmpRepo) await rm(tmpRepo, { recursive: true, force: true });
    // 先让 codegraph 自己摘掉索引（`uninit -f` 会停掉该项目的 daemon），再删夹具目录：
    // 否则每个跑过本用例的机器上都会多留一个指向已删目录的常驻 daemon
    if (productsRoot) {
      try {
        execSync(`codegraph uninit -f "${workdir}"`, { stdio: 'ignore', timeout: 60_000 });
      } catch {
        /* 清理是尽力而为：CLI 不在/已退出都不该让收尾失败 */
      }
      await rm(productsRoot, { recursive: true, force: true });
    }
    // 显式预算：收尾含 6 个 worker 关停 + codegraph uninit（停 daemon）+ rm 索引目录，
    // 实测可超 vitest 默认 hookTimeout(10s)——表现为「13/13 全绿、套件仍 FAIL」（task 3.1 实证）。
    // 本文件其余 beforeAll/it 均带显式超时，这里补齐同一惯例。
  }, 300_000);

  beforeEach(async () => {
    await drainAllQueues();
    await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [Object.values(idOf)]);
    await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM review_routes WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]);
    sent.length = 0;
    await setProject({});
  });

  /** 等一条满足条件的站内信（比「等条数」精确：评审人的指派通知也落在同一个收件箱里） */
  const waitForInbox = async (userId: number, pred: (r: InboxRow) => boolean, ms = WAIT_MS): Promise<InboxRow> => {
    await until(async () => (await inboxOf(userId)).some(pred), ms);
    const hit = (await inboxOf(userId)).filter(pred);
    expect(hit.length, `未等到符合条件的站内信（user=${userId}）`).toBeGreaterThan(0);
    return hit[0];
  };

  // —— ① hook + 轮询两路并存 ——

  it('1. hook + 轮询两路并存：先 POST /hooks/svn/:id 唤醒再跑轮询 → 同一批 revision 只处理一次，游标只推进一次', async () => {
    const r2 = await modifyFile('src/util.c', touchUtilComment('v1'), 'r 注释（hook 路径）');
    const r3 = await modifyFile('src/other/keep.c', SRC['src/other/keep.c'].replace('return 1;', 'return 11;'), 'r 改动（hook 路径）');

    // ① 唤醒信号：真实 HTTP 打到 api 的 webhook 端点（端点自己按密文比对项目级 token）
    const hook = await call('POST', `/hooks/svn/${projectId}`, { headers: { 'x-kb-hook-token': HOOK_TOKEN } });
    expect(hook.status).toBe(202);
    expect(hook.body).toEqual({ ok: true });
    const wakeKey = `${HOOK_WAKE_KEY_PREFIX}${projectId}`;
    expect(await redis.get(wakeKey)).toBe('1'); // 端点只写唤醒键，不触发业务

    // ② 唤醒扫描把键提升成 watch-now job，由真实 Worker 消费 → 游标追到 r3
    //
    // 唤醒键在 db0（api 端点自建客户端写死的 db），本机若同时跑着 dev worker，它会先一步扫走
    // 这个键并删掉。这里在扫描前确认键还在；不在就重发一次 hook（端点幂等，只刷新同一个键）
    // ——被抢走的只是「谁先扫到」，端点的语义（202 + 写键）已在上面断言过。
    if ((await redis.exists(wakeKey)) === 0) {
      await call('POST', `/hooks/svn/${projectId}`, { headers: { 'x-kb-hook-token': HOOK_TOKEN } });
    }
    expect(await watchProcessor.runWakeScan()).toBe(1);
    const advanced = await until(async () => Number((await projectRow()).last_synced_rev) === r3);
    expect(advanced, 'hook 唤醒轮未把游标推到最新 revision').toBe(true);
    expect(await redis.exists(wakeKey)).toBe(0); // 键在入队成功之后才删

    // ③ 再跑轮询：同一批不能被处理第二次（游标是唯一事实源）
    const round = (await poll()) as { revisions: number[]; batchId: string | null };
    expect(round).toEqual({ revisions: [], batchId: null });
    expect(Number((await projectRow()).last_synced_rev)).toBe(r3); // 不回退、不重复推进

    // ④ 落库只此一份：两个 revision 各一行 commits，批次审计一条，impact job 一批
    const rows = await commitsOf();
    expect(rows.map((r) => r.revision)).toEqual([1, r2, r3]);
    expect(rows.filter((r) => r.revision === r2)).toHaveLength(1);
    const batchAudits = (await auditRows('watch')).filter((a) => a.detail.phase === 'batch');
    expect(batchAudits).toHaveLength(1);
    expect(batchAudits[0].detail).toMatchObject({ batchId: `${projectId}-${r3}` });
    // impact job 由 watch 轮的末尾投递，晚于游标写入 ⇒ 等它出现再断言（否则是竞态）
    const batchId = `${projectId}-${r3}`;
    await until(async () => (await impactQueue.getJob(impactJobId(projectId, batchId))) !== undefined, 30_000);
    const impactJob = await impactQueue.getJob(impactJobId(projectId, batchId));
    expect(impactJob).toBeTruthy();
    expect(impactJob?.data.revisions).toEqual([r2, r3]);

    // ⑤ 两路合起来只发一条聚合通知，正文同时含两个 revision
    const inbox = await waitForInbox(idOf.u1, (r) => r.body.includes(`**r${r2}**`));
    expect(inbox.body).toContain(`**r${r3}**`);
    expect((await inboxOf(idOf.u1)).filter((r) => r.body.includes(`**r${r2}**`))).toHaveLength(1);
  }, 300_000);

  // —— ② 聚合防轰炸 ——

  it('2. 聚合防轰炸：一次同步拉到 5 个 revision → fake 渠道的 send 恰好被调用 1 次，站内信恰好 1 条', async () => {
    const revs: number[] = [];
    for (let i = 1; i <= 5; i += 1) {
      revs.push(await modifyFile(`misc/f${i}.c`, miscBody(i, 10 + i), `r 改动 misc/f${i}.c`));
    }

    const round = (await poll()) as { revisions: number[] };
    expect(round.revisions).toEqual(revs); // 一次同步拉到 5 个 revision

    const inbox = await waitForInbox(idOf.u1, (r) => r.body.includes(`**r${revs[4]}**`));
    const mine = await inboxOf(idOf.u1);
    expect(mine).toHaveLength(1); // 站内信一条（整项目订阅者只此一人命中）
    expect(inbox.title).toBe('【T20 主项目】5 个新提交');
    for (const rev of revs) expect(inbox.body).toContain(`**r${rev}**`);
    // 渠道侧：整批只推一条。评审人未配地址、路径订阅者未命中 ⇒ 全批次只有 u1 这一次推送
    expect(sent).toHaveLength(1);
    expect(sentTo(`${users.u1}-wecom`)).toHaveLength(1);
    expect(sentTo(`${users.u2}-wecom`)).toHaveLength(0);
    expect(sentTo(`${users.u3}-wecom`)).toHaveLength(0);

    expect(await notifyAuditOf(`${projectId}-${revs[4]}`)).toMatchObject({
      revs: 5,
      subscribers: 1,
      pushed: 1,
      fallbackInbox: 0,
      quiet: false,
    });
  }, 300_000);

  // —— ③ 路径订阅 ——

  it("3. 路径订阅：只订阅 'src/other/**' 的用户在只改 'src/util.c' 的批次里不发通知、不写站内信", async () => {
    const rev = await modifyFile('src/util.c', touchUtilComment('v2'), 'r 只改 src/util.c');
    await poll();

    // 正例：u3 订阅的正是被改的这个文件，必须收到——没有它，本条在匹配器彻底坏掉时也会「通过」
    const hit = await waitForInbox(idOf.u3, (r) => r.body.includes(`**r${rev}**`));
    expect(sentTo(`${users.u3}-wecom`)).toHaveLength(1);
    const all = await waitForInbox(idOf.u1, (r) => r.body.includes(`**r${rev}**`));
    expect(all.level).toBe('info');

    // 反例：u2 只订阅 src/other/**，本批次没碰这个目录 → 不推送、不写站内信
    expect(await inboxOf(idOf.u2)).toHaveLength(0);
    expect(sentTo(`${users.u2}-wecom`)).toHaveLength(0);
    // 审计口径：命中 2 个订阅者（整项目 + 命中文件的那个），u2 不在其中
    expect(await notifyAuditOf(`${projectId}-${rev}`)).toMatchObject({ subscribers: 2, pushed: 2 });
    expect(hit.body).toContain(`**r${rev}**`);
  }, 300_000);

  // —— ④ 影响面 ——

  it('4. 影响面：通知/评审页的 impact 含改动符号与调用方，且全部 url 形如 /browse/...', async () => {
    const rev = await modifyFile('src/target.c', insertIntoTarget(), 'r 在 target_fn 内新增一行');
    await poll();
    const review = await waitReview(rev);
    const impact = await waitImpact(rev);

    expect(impact.level).toBe('symbol');
    expect(impact.files.map((f) => f.path)).toEqual(['src/target.c']); // Index 路径已剥成项目相对
    // 恰好命中被改的那个函数：hunk 的新行区间覆盖 3..9，target_fn 在 4-7
    expect(impact.files[0].symbols.map((s) => s.name)).toEqual(['target_fn']);
    expect(impact.files[0].symbols[0]).toMatchObject({ kind: 'function', line: 4, path: 'src/target.c' });
    // 调用方来自真实 codegraph 影响半径（main 里调用 target_fn）
    expect(impact.files[0].callers.map((c) => c.name)).toEqual(['main']);
    const urls = [...impact.files[0].symbols, ...impact.files[0].callers].map((s) => s.url);
    expect(urls).toHaveLength(2);
    for (const u of urls) expect(u).toMatch(/^\/browse\/it-t20-p\/it-t20-main\//);

    // 通知正文：影响面 + 主要调用方（符号名走 markdown 转义口径：_ → \_）
    const inbox = await waitForInbox(idOf.u1, (r) => r.body.includes(`**r${rev}**`));
    expect(inbox.body).toContain('影响面：');
    expect(inbox.body).toContain('target\\_fn');
    expect(inbox.body).toContain('主要调用方：');
    expect(inbox.body).toContain('[main](');
    expect(inbox.body).not.toContain('（无影响面信息）');

    // 评审页（REST 详情）看到的是同一份 impact
    const detail = await call('GET', `/reviews/${review.id}`, { cookie: cookies[users.u1] });
    expect(detail.status).toBe(200);
    const view = detail.body as { changedFiles: string[]; impact: CommitImpact };
    expect(view.impact).toMatchObject({ level: 'symbol' });
    expect(view.impact.files[0].symbols[0]).toMatchObject({ name: 'target_fn', line: 4 });
    // changedFiles 只断言「就是这一个文件」：它的路径坐标系（仓库根相对 vs 项目相对）与本条的
    // 验收项（impact 的符号/调用方/链接）无关，见 T20 报告的记账。
    expect(view.changedFiles).toHaveLength(1);
    expect(view.changedFiles[0].endsWith('src/target.c')).toBe(true);
  }, 300_000);

  // —— ⑤ 影响面降级 ——

  it("5. 降级：删掉临时 workdir 的 .codegraph/codegraph.db → impact level='unavailable'，通知里省略影响面段落，评审照常创建", async () => {
    const hidden = `${dbPath}.hidden`;
    await rename(dbPath, hidden); // 「删掉」= 该路径下不再有索引库（同 inode 挪走，跑完原样放回）
    try {
      const rev = await modifyFile('src/other/keep.c', SRC['src/other/keep.c'].replace('return 1;', 'return 12;'), 'r 索引缺失时的提交');
      await poll();

      // 先等 impact 真的落库（降级也是一次落库），再去断言它的形状
      const impact = await waitImpact(rev);
      expect(impact.level).toBe('unavailable');
      expect(impact.reason).toBeTruthy();
      expect(impact.files).toEqual([]);

      // 通知照发：影响面算不出来只是质量项，绝不吞掉「这个提交发生了」
      const inbox = await waitForInbox(idOf.u1, (r) => r.body.includes(`**r${rev}**`));
      expect(inbox.body).not.toContain('影响面');
      expect(inbox.body).not.toContain('主要调用方');
      // 评审照建（降级不阻塞）
      const review = await waitReview(rev);
      expect(review.status).toBe('pending');
    } finally {
      await rename(hidden, dbPath);
    }
    // 索引放回后立即可用：后续用例仍按符号级算（夹具自愈，避免把降级状态带到下一条用例）
    const lookup = new SqliteNodeLookup(dbPath);
    try {
      const nodes = await lookup.inRange('src/util.c', 4, 7);
      expect(nodes.map((n) => n.name)).toContain('util_add');
    } finally {
      lookup.close();
    }
  }, 300_000);

  // —— ⑥ 自动建评审 + 路由 ——

  it('6. 自动建评审 + 路由命中/未命中两例：建 driver/ 与 app/ 两条规则，分别提交只改 driver/ 与只改 other/ 的 revision → 前者指派规则人、后者回落到项目默认评审人', async () => {
    await ds.query(
      `INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1,'driver/**',$2,10), ($1,'app/**',$3,10)`,
      [projectId, [idOf.rd], [idOf.ra]],
    );
    const rDriver = await modifyFile('driver/engine.c', SRC['driver/engine.c'].replace('return 0;', 'return 42;'), 'r 只改 driver/');
    const rOther = await modifyFile('src/other/keep.c', SRC['src/other/keep.c'].replace('return 1;', 'return 13;'), 'r 只改 src/other/');
    await poll();

    const hit = await waitReview(rDriver);
    const miss = await waitReview(rOther);
    expect(hit.assignee_ids).toEqual([idOf.rd]); // 命中 driver/** 规则
    expect(miss.assignee_ids).toEqual([idOf.rvb]); // 两条规则都不命中 → 项目默认评审人
    expect(miss.default_reviewer_ids).toEqual([idOf.rvb]); // 建评审时快照下来，事后可回答「为什么是这些人」

    // 指派通知只发给被指派的人（不是订阅者、不是全体）
    const rdMail = await waitForInbox(idOf.rd, (r) => r.title === `指派评审：T20 主项目 r${rDriver}`);
    expect(rdMail).toMatchObject({ level: 'info', link: `/reviews/${hit.id}` });
    const rvbMail = await waitForInbox(idOf.rvb, (r) => r.title === `指派评审：T20 主项目 r${rOther}`);
    expect(await inboxOf(idOf.ra)).toHaveLength(0); // app/** 规则存在但没命中，规则人一条也不该收到
  }, 300_000);

  // —— ⑦ 权限矩阵 ——

  it('7. 权限矩阵（多票共识）：anon 401；名单外 403；admin 非指派 403「仅被指派评审人可操作」；首票保持非终态、末票定稿并撤销超时任务', async () => {
    await ds.query(`INSERT INTO review_routes (project_id, pattern, reviewer_ids, priority) VALUES ($1,'misc/**',$2,5)`, [projectId, [idOf.rvb, idOf.rd]]);
    try {
      const revs: number[] = [];
      for (const i of [1, 2, 3]) revs.push(await modifyFile(`misc/f${i}.c`, miscBody(i, 40 + i), 'r 权限矩阵'));
      await poll();
      const [a, b, c] = [await waitReview(revs[0]), await waitReview(revs[1]), await waitReview(revs[2])];
      expect(a.assignee_ids).toEqual([idOf.rvb, idOf.rd]);
      const anon = await transition(Number(c.id), 'approved');
      expect(anon.status).toBe(401);
      expect((await reviewOf(revs[2]))!.status).toBe('pending');
      const outsider = await transition(Number(b.id), 'approved', cookies[users.u1]);
      expect(outsider.status).toBe(403);
      expect((await reviewOf(revs[1]))!.status).toBe('pending');
      const byAdmin = await transition(Number(c.id), 'approved', cookies[users.admin]);
      expect(byAdmin.status).toBe(403);
      expect((byAdmin.body as { message?: string }).message).toBe('仅被指派评审人可操作');
      expect((await reviewOf(revs[2]))!.status).toBe('pending');
      const remindId = reviewTimeoutJobId(Number(a.id), 'remind');
      expect(await timeoutQueue.getJob(remindId)).toBeTruthy();
      const first = await transition(Number(a.id), 'approved', cookies[users.rvb]);
      expect(first.status).toBe(200);
      expect((await reviewOf(revs[0]))!.status).toBe('reviewing');
      expect(await timeoutQueue.getJob(remindId)).toBeTruthy();      // 首票不撤超时
      const second = await transition(Number(a.id), 'approved', cookies[users.rd]);
      expect(second.status).toBe(200);
      const rowA = await reviewOf(revs[0]);
      expect(rowA).toMatchObject({ status: 'approved', decided_by: idOf.rd });   // 末票人记名
      expect(rowA!.decided_at).toBeTruthy();
      expect(await until(async () => (await timeoutQueue.getJob(reviewTimeoutJobId(Number(a.id), 'remind'))) === undefined)).toBe(true);
      expect(await timeoutQueue.getJob(reviewTimeoutJobId(Number(a.id), 'escalate'))).toBeUndefined();
    } finally {
      await ds.query(`DELETE FROM review_routes WHERE project_id=$1 AND pattern='misc/**'`, [projectId]);
    }
  }, 300_000);

  // —— ⑧ 行级评论 ——

  it('8. 行级评论：对 diff 某文件某行评论 → 落库、GET 可见、authorName 正确', async () => {
    const rev = await modifyFile('src/util.c', insertIntoUtilAdd('add2'), 'r 供行级评论');
    await poll();
    const review = await waitReview(rev);

    const body = '这一行把打印塞进了加法里，建议拆开';
    const created = await call('POST', `/reviews/${review.id}/comments`, {
      cookie: cookies[users.u1],
      body: { path: 'src/util.c', line: 6, body },
    });
    expect(created.status).toBe(201);
    const view = created.body as { id: number; authorName: string; path: string; line: number; source: string; engine: string | null };
    expect(view).toMatchObject({ path: 'src/util.c', line: 6, authorName: users.u1, source: 'human', engine: null });

    const rows = await commentsOf(Number(review.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ path: 'src/util.c', line: 6, author_id: idOf.u1, source: 'human' });

    const list = await call('GET', `/reviews/${review.id}/comments`, { cookie: cookies[users.u1] });
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject([{ id: view.id, path: 'src/util.c', line: 6, body, authorName: users.u1 }]);
    // 评论只是表达意见：状态一动不动（流转是行使结论权，权限口径不同）
    expect((await reviewOf(rev))!.status).toBe('pending');
  }, 300_000);

  // —— ⑨ 超时提醒 ——

  it('9. 超时提醒：把 review_timeout_hours 设到最小可测（直接构造 delay=1s 的 timeout job）→ 评审人收到提醒；再升级 → admin 收到提醒；评审状态未变', async () => {
    await setProject({ timeoutHours: 1, escalateHours: 1 }); // 列是 INTEGER：最小可测单位是 1 小时
    const rev = await modifyFile('misc/f2.c', miscBody(2, 30), 'r 超时提醒');
    await poll();
    const review = await waitReview(rev);
    const id = Number(review.id);
    expect(review.assignee_ids).toEqual([idOf.rvb]);

    // 生产路径已按 1h / 2h 排好两个 delayed job；这里把它们换成同名、delay=1s 的 job
    // （只改等待时长，不改任何实现：跑的还是 QUEUE_REVIEW_TIMEOUT 上的真实 Worker）
    for (const phase of ['remind', 'escalate'] as const) {
      const jid = reviewTimeoutJobId(id, phase);
      const old = await timeoutQueue.getJob(jid);
      if (old) await old.remove();
      await timeoutQueue.add('timeout', { reviewId: id, escalate: phase === 'escalate' }, { jobId: jid, delay: 1000, removeOnComplete: true });
    }

    const reminder = await waitForInbox(idOf.rvb, (r) => r.title.startsWith('评审超时提醒'), 90_000);
    expect(reminder.title).toBe(`评审超时提醒：T20 主项目 r${rev}`);
    expect(reminder).toMatchObject({ link: `/reviews/${id}`, level: 'info' });
    // 提醒只是「催」：状态与决策人一概不动（design §7 明令不自动改状态）
    const afterRemind = await reviewOf(rev);
    expect(afterRemind).toMatchObject({ status: 'pending', decided_at: null, decided_by: null });

    const escalation = await waitForInbox(idOf.admin, (r) => r.title.startsWith('评审超时升级'), 90_000);
    expect(escalation).toMatchObject({ level: 'alert', link: `/reviews/${id}` });
    expect(escalation.body).toContain(`r${rev}`);
    expect((await reviewOf(rev))!.status).toBe('pending'); // 升级同样不改状态
    const audits = (await auditRows('review')).filter((a) => a.detail.reason === 'timeout-escalated');
    expect(audits).toHaveLength(1);
    // 升级最多一次：重复 run 不再刷 admin 收件箱
    await timeoutProcessor.run(id, true);
    expect((await inboxOf(idOf.admin)).filter((r) => r.title.startsWith('评审超时升级'))).toHaveLength(1);
  }, 300_000);

  // —— ⑩ 结果回流 ——

  it('10. 结果回流：作者（commits.author）在平台 → 收到终态通知；不在平台 → 只给 admin 站内信', async () => {
    const rMapped = await modifyFile('misc/f3.c', miscBody(3, 31), 'r 作者在平台');
    const rUnmapped = await modifyFile('misc/f4.c', miscBody(4, 32), 'r 作者不在平台');
    await poll();
    const mapped = await waitReview(rMapped);
    const unmapped = await waitReview(rUnmapped);
    // 提交人身份以 commits.author 为准（svn 提交者是本机用户，这里把它对齐到平台用户名）
    await ds.query(`UPDATE commits SET author=$3 WHERE project_id=$1 AND revision=$2`, [projectId, rMapped, users.author]);
    await ds.query(`UPDATE commits SET author=$3 WHERE project_id=$1 AND revision=$2`, [projectId, rUnmapped, 'svn-only-user']);

    // ① 映射得到 → 只推给提交人（api 投 direct job，worker 落站内信；订阅者不参与广播）
    const ok = await transition(Number(mapped.id), 'approved', cookies[users.rvb]);
    expect(ok.status).toBe(200);
    const mail = await waitForInbox(idOf.author, (r) => r.title.startsWith('评审通过'));
    expect(mail.title).toBe(`评审通过：T20 主项目 r${rMapped}`);
    expect(mail).toMatchObject({ level: 'info', link: `/reviews/${mapped.id}` });
    expect(mail.body).toContain(`r${rMapped}`);
    expect(sentTo(`${users.author}-wecom`)).toHaveLength(0); // 提交人未配地址 → 站内信兜底
    const u1Mail = await inboxOf(idOf.u1);
    expect(u1Mail.filter((r) => r.title.includes('评审'))).toHaveLength(0); // 定向消息不向订阅者扩散

    // ② 映射不到 → 只给 admin 站内信 + 审计；不投空收件人的 direct job
    const rejected = await transition(Number(unmapped.id), 'rejected', cookies[users.rvb]);
    expect(rejected.status).toBe(200);
    const adminMail = await waitForInbox(idOf.admin, (r) => r.title.includes('评审结果未能通知到提交人'));
    expect(adminMail.body).toContain('svn-only-user');
    expect(adminMail.link).toBe(`/reviews/${unmapped.id}`);
    expect(await inboxOf(idOf.author)).toHaveLength(1); // 没有新增（还是①那条）
    const audits = (await auditRows('review')).filter((a) => a.detail.reason === 'author-unmapped');
    expect(audits).toHaveLength(1);
    expect(audits[0].detail).toMatchObject({ author: 'svn-only-user' });
  }, 300_000);

  // —— ⑪ AI 初审：真实调用一次 + 失败降级 ——

  describe('11. llm-rag 真实调用一次 + 失败降级', () => {
    it.skipIf(!LLM_READY)('11a. 真实 llm-rag 初审：ai_state=done 且存在 source=ai 的评论（评审状态仍是 pending）', async () => {
      await setProject({ aiEnabled: true, aiEngine: 'llm-rag' });
      const rev = await modifyFile('src/util.c', buggyUtil(), 'r 引入空指针缺陷供 AI 初审');
      await poll();
      const review = await waitReview(rev);
      expect(review).toMatchObject({ ai_state: 'pending', ai_engine: 'llm-rag' }); // 建评审时按开关落 pending

      // 真实队列驱动：T13 入队 → ai-review 消费者（真引擎 + 真 LLM 端点）→ 落评论
      const settled = await until(async () => (await reviewOf(rev))!.ai_state !== 'pending', 240_000);
      expect(settled, 'AI 初审未在时限内收口').toBe(true);
      const after = await reviewOf(rev);
      expect(after!.ai_state).toBe('done');
      expect(after!.ai_error).toBeNull();

      const rows = await commentsOf(Number(review.id));
      expect(rows.length, '真实 LLM 初审未产出任何意见').toBeGreaterThan(0);
      for (const row of rows) expect(row).toMatchObject({ source: 'ai', author_id: null, engine: 'llm-rag' });
      // AI 无状态变更权：跑完初审后评审仍等人处理
      expect(after!.status).toBe('pending');
      expect(after!.decided_at).toBeNull();
      expect(after!.decided_by).toBeNull();
    }, 300_000);

    it('11b. 失败降级：fake 引擎抛错 → ai_state=unavailable 且 status 仍 pending（无条件跑）', async () => {
      await setProject({ aiEnabled: true, autoReview: false }); // 评审行由本用例直接插入，避免队列里的真实 job 抢跑
      const rev = await modifyFile('misc/f5.c', miscBody(5, 33), 'r 供降级用例');
      await poll(); // auto_review=false → 不建评审
      expect(await reviewOf(rev)).toBeUndefined();

      const inserted = (await ds.query(
        `INSERT INTO reviews (project_id, revision, status, assignee_ids, default_reviewer_ids, ai_state, ai_engine)
         VALUES ($1,$2,'pending',$3,$3,'pending','llm-rag') RETURNING id`,
        [projectId, rev, [idOf.rvb]],
      )) as Array<{ id: number }>;
      const id = inserted[0].id;

      const result = await runAiWithFailingEngine(id, 'LLM 端点 502');
      expect(result).toEqual({ state: 'unavailable', findings: 0, error: 'LLM 端点 502' });

      const row = (await ds.query(`SELECT * FROM reviews WHERE id=$1`, [id]))[0];
      expect(row.ai_state).toBe('unavailable');
      expect(String(row.ai_error)).toContain('LLM 端点 502');
      expect(row.status).toBe('pending'); // 降级绝不阻塞评审
      expect(row.decided_at).toBeNull();
      expect(await commentsOf(id)).toHaveLength(0); // 不写半截评论

      // 降级必须被看见：admin 告警（alert）+ ai/error 审计
      const mail = await waitForInbox(idOf.admin, (r) => r.title.startsWith('AI 初审失败'));
      expect(mail).toMatchObject({ level: 'alert', link: `/reviews/${id}` });
      expect(mail.body).toContain('T20 主项目');
      const audits = (await auditRows('ai')).filter((a) => a.detail.reason === 'ai-review-failed');
      expect(audits).toHaveLength(1);
      expect(audits[0].detail).toMatchObject({ reviewId: id });
    }, 300_000);
  });

  // —— ⑫ 静默时段 ——

  it('12. 静默时段：把项目 quiet_hours 设成覆盖「现在」的区间 → info 批次只写站内信不推送；同步失败产生的 alert 仍送达', async () => {
    const quiet = quietAroundNow();
    await setProject({ quietHours: quiet });
    const rev = await modifyFile('misc/f1.c', miscBody(1, 40), 'r 静默期提交');
    await poll();

    // ① info 批次：站内信照写（落点永远写入），渠道一次都不推
    const inbox = await waitForInbox(idOf.u1, (r) => r.body.includes(`**r${rev}**`));
    expect(inbox.level).toBe('info');
    expect(sentTo(`${users.u1}-wecom`)).toHaveLength(0);
    expect(await notifyAuditOf(`${projectId}-${rev}`)).toMatchObject({ quiet: true, pushed: 0 });
    await waitReview(rev); // 静默只影响「推不推」，评审链路照走

    // ② 同步失败产生的 alert：静默不吞告警（对坏项目开同一个静默区间后触发一次真实终态告警）
    await ds.query(`UPDATE projects SET quiet_hours=$2 WHERE id=$1`, [badProjectId, JSON.stringify(quiet)]);
    const watchSvc = new WatchWorkerService(ds);
    await watchSvc.handleJobFailed(
      { id: 't20-bad', data: { projectId: badProjectId }, opts: { attempts: 1 }, attemptsMade: 1 } as never,
      new Error('svn 不可达：E170001'),
    );
    const adminAlert = await waitForInbox(idOf.admin, (r) => r.title.startsWith('提交监听失败'));
    expect(adminAlert).toMatchObject({ level: 'alert', link: `/projects/${badProjectId}`, read_at: null });
    expect((await ds.query(`SELECT status FROM projects WHERE id=$1`, [badProjectId]))[0].status).toBe('error');
    // 注：watch 的终态告警走 `writeInboxToAdmins`（**只落站内信、不经渠道**，T5 的既有设计），
    // 故这条断言的是「静默不吞告警」；渠道侧的 alert 豁免由下面 ③ 覆盖。

    // ③ 走 notify 管线的 alert（生产里超时升级 / AI 降级告警走的同一条路）在静默期内仍然推送
    await setProject({ aiEnabled: true, quietHours: quiet });
    const degraded = await runAiWithFailingEngine(Number((await reviewOf(rev))!.id), '静默期内的引擎故障');
    expect(degraded.state).toBe('unavailable');
    const pushed = await until(async () => sentTo(`${users.admin}-wecom`).length > 0, 60_000);
    expect(pushed, 'alert 被静默时段吃掉了：渠道一次推送都没有').toBe(true);
    expect(sentTo(`${users.admin}-wecom`)).toHaveLength(1);
    const alertRow = await waitForInbox(idOf.admin, (r) => r.title.startsWith('AI 初审失败'));
    expect(alertRow.level).toBe('alert');
  }, 300_000);
});
