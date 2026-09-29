import 'reflect-metadata';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import type { LlmClient } from '@kb/llm-client';
import {
  AI_DIFF_DEFAULT_BUDGET,
  AI_IMPACT_DEFAULT_BUDGET,
  AI_OUTPUT_DEFAULT_BUDGET_TOKENS,
  AI_REQUEST_DEFAULT_TIMEOUT_MS,
  QUEUE_AI_REVIEW,
  QUEUE_REVIEW_TIMEOUT,
  loadPlatformConfig,
  projectWorkdir,
  type AIReviewer,
  type AiReviewJobData,
  type CommitImpact,
  type DiffFile,
  type Finding,
  type ReviewInput,
} from '@kb/shared';
import { NotifyProcessor } from '../src/notify/notify.processor';
import { NotifyWorkerService } from '../src/notify/notify-worker.service';
import { TRUNCATION_MARK } from '../src/ai/budget';
import { EngineRegistry, type EngineNotifier } from '../src/ai/engine-registry';
import { AiReviewProcessor, type AiReviewDeps } from '../src/ai/ai-review.processor';
import { MAX_CONTEXT_SYMBOLS, createContextProvider } from '../src/ai/context-provider';
import { AiReviewWorkerService, dispatchAiReviewJob } from '../src/ai/ai-review-worker.service';
import { AI_REVIEW_JOB_NAME, ReviewProcessor } from '../src/review/review.processor';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

process.env.KB_PG_DB ||= 'kb_test';

/** 队列隔离：本文件真跑 ai-review 队列的 add（验证自定义 jobId 陷阱），与其它集成用例分开 */
const REDIS_DB = 14;

/**
 * AI 初审编排的集成（真实 PG + 真实 Redis）：
 * ① AI 意见落 `review_comments`（source=ai、author_id NULL、引擎名标注）与 **AI 无状态变更权**；
 * ② 降级路径的两条到达路径（admin 告警站内信 + `ai/error` 审计）；
 * ③ 上下文取回层的三分法（命中/未命中/格式漂移）与它的可观测面；
 * ④ 与 T13 的入队接线（真队列 + 无自定义 jobId）。
 *
 * 引擎一律用 fake（`engine='fake'`）：本文件要断言的是**编排对引擎产物的处置**，
 * 引擎自身的行为已由 `llm-rag.reviewer.spec` / `claude-headless.reviewer.spec` 覆盖。
 * `notify` 用**真实** NotifyProcessor 但 `channelsOf` 恒为空 Map——要断言的是
 * 「谁收到了站内信、写了几行、ai_state 变成什么」，渠道投递本身已由 notify 侧用例覆盖。
 */
d('AI 初审编排：意见落库、降级、上下文取回（集成：真实 PG + Redis）', () => {
  let ds: DataSource;
  let notify: NotifyProcessor;
  let conn: { host: string; port: number; db: number };
  let aiQueue: Queue<AiReviewJobData>;
  let timeoutQueue: Queue;
  let projectId: number;
  let admin: number;
  let reviewer: number;
  let productsRoot: string;
  /** 项目工作副本路径（= productsRoot/<产品 slug>/<项目 slug>），beforeAll 里按临时 productsRoot 求值 */
  let WORKDIR: string;

  const ISO = '2026-09-18T10:00:00.000Z';
  /** 影响面「算不出来」的形态（processor 的兜底：commits.impact 为 NULL 时用它） */
  const NO_IMPACT: CommitImpact = { level: 'unavailable', computed_at: ISO, files: [] };

  /** 站内信行（只关心 admin 收到了什么） */
  const inbox = async (): Promise<Array<{ user_id: number; title: string; body: string; link: string | null; level: string }>> =>
    (await ds.query(`SELECT user_id, title, body, link, level FROM notifications WHERE user_id=$1 ORDER BY id`, [admin])) as never;

  /** 本项目的 AI 审计行（notify 侧另写 kind='notify'，这里按 kind 过滤） */
  const aiAudits = async (): Promise<Array<{ status: string; detail: Record<string, unknown> }>> =>
    (await ds.query(`SELECT status, detail FROM sync_events WHERE project_id=$1 AND kind='ai' ORDER BY id`, [
      projectId,
    ])) as never;

  const reviewRow = async (id: number): Promise<Record<string, unknown>> =>
    (await ds.query(`SELECT * FROM reviews WHERE id=$1`, [id]))[0];

  const comments = async (reviewId: number): Promise<Array<Record<string, unknown>>> =>
    (await ds.query(
      `SELECT path, line, body, author_id, source, engine FROM review_comments WHERE review_id=$1 ORDER BY id`,
      [reviewId],
    )) as never;

  const setProject = async (patch: { aiEnabled?: boolean; aiEngine?: string } = {}): Promise<void> => {
    await ds.query(`UPDATE projects SET auto_review=true, default_reviewer_ids=$2, ai_review_enabled=$3, ai_engine=$4 WHERE id=$1`, [
      projectId,
      [reviewer],
      patch.aiEnabled ?? true,
      patch.aiEngine ?? 'llm-rag',
    ]);
  };

  const addCommit = async (revision: number, impact: CommitImpact | null = null): Promise<void> => {
    await ds.query(
      `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files, impact)
       VALUES ($1,$2,'it-t19-author',$3,$4,$5,$6)
       ON CONFLICT (project_id, revision) DO UPDATE SET impact = EXCLUDED.impact, changed_files = EXCLUDED.changed_files`,
      [projectId, revision, ISO, `r${revision} 的提交说明`, JSON.stringify(['driver/a.c']), impact ? JSON.stringify(impact) : null],
    );
  };

  const addReview = async (revision: number, opts: { aiState?: string } = {}): Promise<number> => {
    const rows = (await ds.query(
      `INSERT INTO reviews (project_id, revision, status, assignee_ids, ai_state, ai_engine)
       VALUES ($1,$2,'pending',$3,$4,'llm-rag') RETURNING id`,
      [projectId, revision, [reviewer], opts.aiState ?? 'pending'],
    )) as Array<{ id: number }>;
    return rows[0].id;
  };

  // —— 测试替身 ——

  const fakeReviewer = (findings: Finding[], over: Partial<AIReviewer> = {}): AIReviewer => ({
    engine: 'fake',
    review: async () => findings,
    health: async () => true,
    ...over,
  });

  /** 计数版 fake 引擎：用来钉「该调的一次不落、不该调的绝不调」 */
  const countingReviewer = (findings: Finding[], engineName = 'fake'): AIReviewer & { calls: number } => {
    const r = {
      engine: engineName,
      calls: 0,
      health: async () => true,
      review: async () => {
        r.calls += 1;
        return findings;
      },
    };
    return r;
  };

  /** 引擎注册表替身：本文件只关心「编排据此做了什么」，探测与降级逻辑由 T18 的用例覆盖 */
  const registryStub = (engine: AIReviewer, probe: { ok: boolean; fallback: boolean } = { ok: true, fallback: false }): EngineRegistry =>
    ({ get: () => engine, probe: async () => probe }) as unknown as EngineRegistry;

  const processor = (over: Partial<AiReviewDeps> = {}): AiReviewProcessor =>
    new AiReviewProcessor({
      ds,
      engines: () => registryStub(fakeReviewer([])),
      contextProvider: async () => [],
      loadDiff: async () => [],
      notify: notify as unknown as EngineNotifier,
      ...over,
    });

  beforeAll(async () => {
    // products/ 只读铁律：夹具的 productsRoot 一律落在系统临时目录，绝不碰真实 FGV100 工作副本
    productsRoot = mkdtempSync(join(tmpdir(), 'kb-t19-products-'));
    process.env.KB_PRODUCTS_ROOT = productsRoot;
    WORKDIR = join(productsRoot, 'it-t19-p', 'it-t19-main');

    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    await ds.query(`INSERT INTO products (slug, name) VALUES ('it-t19-p','AI 初审产品') ON CONFLICT (slug) DO NOTHING`);
    await ds.query(`DELETE FROM projects WHERE slug = 'it-t19-main'`);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, 'it-t19-main', 'AI 初审主项目', 'file:///nonexistent', 'ready', 'ready' FROM products WHERE slug='it-t19-p'`,
    );
    projectId = (await ds.query(`SELECT id FROM projects WHERE slug='it-t19-main'`))[0].id;

    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES
        ('it-t19-admin','x','admin'), ('it-t19-rev','x','user')
       ON CONFLICT (username) DO UPDATE SET role = EXCLUDED.role`,
    );
    admin = (await ds.query(`SELECT id FROM users WHERE username='it-t19-admin'`))[0].id;
    reviewer = (await ds.query(`SELECT id FROM users WHERE username='it-t19-rev'`))[0].id;

    conn = { host: cfg.redis.host, port: cfg.redis.port, db: REDIS_DB };
    aiQueue = new Queue(QUEUE_AI_REVIEW, { connection: conn });
    timeoutQueue = new Queue(QUEUE_REVIEW_TIMEOUT, { connection: conn });
    // 真渠道装配已由 notify-worker.service.spec 覆盖：这里恒为空 Map → 只走站内信
    notify = new NotifyProcessor({ ds, channelsOf: async () => new Map(), llm: null });
  }, 180_000);

  afterAll(async () => {
    await aiQueue?.close().catch(() => undefined);
    await timeoutQueue?.close().catch(() => undefined);
    if (ds) {
      await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[admin, reviewer]]).catch(() => undefined);
      await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]).catch(() => undefined);
      await ds.query(`DELETE FROM projects WHERE slug='it-t19-main'`).catch(() => undefined);
      await ds.query(`DELETE FROM users WHERE username LIKE 'it-t19-%'`).catch(() => undefined);
      await ds.destroy().catch(() => undefined);
    }
    // 夹具的 productsRoot 落在系统临时目录：跑完自己收干净（不留 kb-t19-* 残骸）
    rmSync(productsRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const q of [aiQueue, timeoutQueue]) {
      for (const j of await q.getJobs(['delayed', 'waiting', 'active', 'completed', 'failed'])) {
        await j.remove().catch(() => undefined);
      }
    }
    await ds.query(`DELETE FROM notifications WHERE user_id = ANY($1)`, [[admin, reviewer]]);
    await ds.query(`DELETE FROM sync_events WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM reviews WHERE project_id=$1`, [projectId]);
    await ds.query(`DELETE FROM commits WHERE project_id=$1`, [projectId]);
    await setProject();
  });

  // —— ① 成功路径：意见落库 + AI 无状态变更权 ——

  it("成功：ai_state='done'、逐条落库 source='ai'、author_id 全 NULL、engine 标注生效引擎", async () => {
    await addCommit(101, NO_IMPACT);
    const id = await addReview(101);
    const findings: Finding[] = [
      { path: 'driver/a.c', line: 12, severity: 'error', message: '空指针风险', evidence: 'if (p == NULL) 后立即解引用' },
      { path: 'driver/a.c', line: null, severity: 'info', message: '整体结构清晰' },
    ];

    const result = await processor({ engines: () => registryStub(fakeReviewer(findings)) }).run(id);

    expect(result).toEqual({ state: 'done', findings: 2 });
    expect(await reviewRow(id)).toMatchObject({ ai_state: 'done', ai_error: null, ai_engine: 'llm-rag' });

    const rows = await comments(id);
    expect(rows).toHaveLength(2);
    // 字段语义与 T14 的 addAi 完全一致：author_id=NULL、source='ai'、engine 必填、锚点可空
    expect(rows[0]).toMatchObject({
      path: 'driver/a.c',
      line: 12,
      author_id: null,
      source: 'ai',
      engine: 'fake', // 落的是**实际生效**的引擎，不是项目配置里的那个名字
      // body 拼装与 T14 的 composeAiBody 逐字一致（同一 finding 经两条写入路径必须长得一样）
      body: '[error] 空指针风险\n\n证据：if (p == NULL) 后立即解引用',
    });
    // 第二条是整体意见：line=null ⇒ path 也归一成 NULL（ck_review_comments_anchor 是双向等式，
    // 留着 path 而 line 为 NULL 会被 PG 拒绝）
    expect(rows[1]).toMatchObject({ path: null, line: null, author_id: null, source: 'ai', engine: 'fake' });
    expect(rows[1].body).toBe('[info] 整体结构清晰');
    // 成功路径保持安静：没有告警、没有 ai/* 审计
    expect(await inbox()).toHaveLength(0);
    expect(await aiAudits()).toHaveLength(0);
  }, 120_000);

  it("AI 无状态变更权：跑完初审后 status 仍为 'pending'，决策人/决策时间不被碰", async () => {
    await addCommit(102, NO_IMPACT);
    const id = await addReview(102);

    await processor({ engines: () => registryStub(fakeReviewer([{ path: 'a.c', line: 3, severity: 'warn', message: 'x' }])) }).run(id);

    const row = await reviewRow(id);
    expect(row.status).toBe('pending');
    expect(row.decided_at).toBeNull();
    expect(row.decided_by).toBeNull();
    expect(row.ai_state).toBe('done'); // 改的是 AI 状态，不是评审状态
  }, 120_000);

  it('幂等：同一 reviewId 跑两次 → 引擎只被调一次、comments 仍只有 N 条、ai_state 仍 done', async () => {
    await addCommit(103, NO_IMPACT);
    const id = await addReview(103);
    const engine = countingReviewer([{ path: 'a.c', line: 1, severity: 'warn', message: 'x' }]);
    const p = processor({ engines: () => registryStub(engine) });

    const first = await p.run(id);
    const second = await p.run(id);

    expect(first).toEqual({ state: 'done', findings: 1 });
    // 第二次早退：不重跑引擎、不重复写评论（否则评审页会出现两份「AI 生成」）
    expect(second.state).toBe('done');
    expect(engine.calls).toBe(1);
    expect(await comments(id)).toHaveLength(1);
    expect(await reviewRow(id)).toMatchObject({ ai_state: 'done' });
  }, 120_000);

  it('findings 为空是合法结果：ai_state 记 done（「没找到问题」≠「没看成」）、不写评论', async () => {
    await addCommit(104, NO_IMPACT);
    const id = await addReview(104);

    const result = await processor({ engines: () => registryStub(fakeReviewer([])) }).run(id);

    expect(result).toEqual({ state: 'done', findings: 0 });
    expect(await reviewRow(id)).toMatchObject({ ai_state: 'done', ai_error: null });
    expect(await comments(id)).toHaveLength(0);
  }, 120_000);

  // —— ② 输入组装：diff / impact / workdir ——

  it('ReviewInput 的 diff 与 impact 取自注入面：commits.impact 有值就用它，NULL 才退成 unavailable', async () => {
    const impact: CommitImpact = {
      level: 'symbol',
      computed_at: ISO,
      files: [
        {
          path: 'driver/a.c',
          level: 'symbol',
          symbols: [{ name: 'picStore_DISK', path: 'driver/a.c', line: 7, kind: 'function', url: '/browse/p/j/driver/a.c#L7' }],
          callers: [],
        },
      ],
    };
    await addCommit(105, impact);
    const id = await addReview(105);
    const diff: DiffFile[] = [{ path: 'driver/a.c', additions: 1, deletions: 0, hunks: [] }];
    let seen: ReviewInput | undefined;

    await processor({
      loadDiff: async (pid, rev) => {
        expect(pid).toBe(projectId);
        expect(rev).toBe(105);
        return diff;
      },
      engines: () =>
        registryStub(
          fakeReviewer([], {
            review: async (input) => {
              seen = input;
              return [];
            },
          }),
        ),
    }).run(id);

    expect(seen?.diff).toEqual(diff);
    expect(seen?.impact).toEqual(impact);
    expect(seen?.projectId).toBe(projectId);
  }, 120_000);

  it('workdir 指向项目工作副本（productsRoot/<产品 slug>/<项目 slug>）——claude-headless 的 codegraph 索引就在这里', async () => {
    await addCommit(106, NO_IMPACT);
    const id = await addReview(106);
    const workdirs: string[] = [];

    await processor({
      engines: (_pid, workdir) => {
        workdirs.push(workdir);
        return registryStub(fakeReviewer([]));
      },
      contextProvider: async (_input, workdir) => {
        workdirs.push(workdir);
        return [];
      },
    }).run(id);

    expect(workdirs).toEqual([
      projectWorkdir(productsRoot, 'it-t19-p', 'it-t19-main'),
      projectWorkdir(productsRoot, 'it-t19-p', 'it-t19-main'),
    ]);
  }, 120_000);

  // —— ③ 降级：不能静默，也不能阻塞 ——

  it('引擎抛错 → ai_state=unavailable + ai_error 带原因 + admin 收到 level=alert 站内信 + 审计 ai/error；status 仍 pending', async () => {
    await addCommit(107, NO_IMPACT);
    const id = await addReview(107);

    const result = await processor({
      engines: () =>
        registryStub(
          fakeReviewer([], {
            review: async () => {
              throw new Error('LLM 端点 502');
            },
          }),
        ),
    }).run(id);

    expect(result.state).toBe('unavailable');
    const row = await reviewRow(id);
    expect(row.ai_state).toBe('unavailable');
    expect(String(row.ai_error)).toContain('LLM 端点 502');
    expect(row.status).toBe('pending'); // 降级同样不改评审状态
    expect(await comments(id)).toHaveLength(0);

    const mail = await inbox();
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ user_id: admin, level: 'alert', link: `/reviews/${id}` });
    expect(mail[0].body).toContain('AI 初审主项目'); // 哪个项目出事必须写在告警里
    const audits = await aiAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ status: 'error' });
    expect(audits[0].detail).toMatchObject({ reason: 'ai-review-failed', reviewId: id });
  }, 120_000);

  it('probe 不通且**无路可退**（配置的就是默认引擎、它也不健康）→ 降级分支：不调用 review()、ai_error=引擎不可用', async () => {
    await addCommit(108, NO_IMPACT);
    const id = await addReview(108);
    // 引擎名与项目配置一致 = 注册表没有把请求换成别的引擎 = 没有回退可用
    const engine = countingReviewer([], 'llm-rag');

    const result = await processor({ engines: () => registryStub(engine, { ok: false, fallback: false }) }).run(id);

    expect(result.state).toBe('unavailable');
    expect(engine.calls).toBe(0); // 引擎已经说了自己不可用，再去调用只会白等一次超时
    const row = await reviewRow(id);
    expect(row.ai_state).toBe('unavailable');
    expect(String(row.ai_error)).toBe('引擎不可用：llm-rag');
    expect(row.status).toBe('pending');
    expect(await inbox()).toHaveLength(1);
    expect(await inbox()).toMatchObject([{ level: 'alert' }]);
    expect((await aiAudits())[0]).toMatchObject({ status: 'error' });
  }, 120_000);

  it('设计 §5.2 自动回退：连续探测失败降级后，初审改用默认引擎继续跑通（不是每次都落 unavailable）', async () => {
    await addCommit(119, NO_IMPACT);
    const id = await addReview(119);
    await setProject({ aiEngine: 'claude-headless' });

    // **真注册表**（真降级机制，不是替身）：claude 二进制探不通，llm-rag 侧注入真 LLM 客户端。
    // 只有连续 2 次探测失败才降级，因此第 1 次投递会 unavailable、第 2 次才吃到回退——
    // 这正是生产里「引擎坏了之后的下一个任务」的真实序列。
    const llm: LlmClient = {
      chat: async () => JSON.stringify([{ path: 'driver/a.c', line: 1, severity: 'warn', message: '由 llm-rag 产出', evidence: 'e' }]),
      chatStream: async function* () {
        yield '';
      },
      health: async () => true,
    };
    const registry = new EngineRegistry({
      workdir: WORKDIR,
      llm,
      contextProvider: async () => [],
      contextBudget: 8192,
      diffBudget: AI_DIFF_DEFAULT_BUDGET,
      impactBudget: AI_IMPACT_DEFAULT_BUDGET,
      outputBudgetTokens: AI_OUTPUT_DEFAULT_BUDGET_TOKENS,
      requestTimeoutMs: AI_REQUEST_DEFAULT_TIMEOUT_MS,
      projectId,
      ds,
      notify: notify as unknown as EngineNotifier,
      run: async (args: string[]) => {
        // --version = 健康探测；审查调用同样失败（CLI 坏掉时两者一起坏）
        if (args[0] === '--version') throw new Error('spawn claude ENOENT');
        throw new Error('claude 退出码 127');
      },
    });
    const p = processor({ engines: () => registry });

    // 第 1 次：探不通、计数未达阈值 ⇒ 无路可退 ⇒ 降级（AI 状态 unavailable，评审本身不受影响）
    expect((await p.run(id)).state).toBe('unavailable');
    expect(await reviewRow(id)).toMatchObject({ ai_state: 'unavailable', status: 'pending' });
    expect(await comments(id)).toHaveLength(0);

    // 第 2 次：连续失败达阈值 ⇒ 注册表降级 ⇒ get() 回退到 llm-rag ⇒ **初审继续工作**
    const second = await p.run(id);
    expect(second.state).toBe('done');
    const row = await reviewRow(id);
    expect(row.ai_state).toBe('done'); // 关键：不是 unavailable
    expect(row.ai_engine).toBe('claude-headless'); // 项目配置仍是它（谁被配置 ≠ 谁实际干活）
    expect(await comments(id)).toMatchObject([{ engine: 'llm-rag', body: '[warn] 由 llm-rag 产出\n\n证据：e' }]);
  }, 120_000);

  it('降级告警只发一次：同一原因+引擎在同进程内连刷多次，admin 站内信 1 条而审计按次数记录', async () => {
    const boom = { review: async () => { throw new Error('LLM 端点 502'); } };
    // 同一个处理器实例 = 同一个进程（告警闸是进程内状态，与 T18 的 fallbackAlerted 同款）
    const p = processor({ engines: () => registryStub(fakeReviewer([], boom)) });
    const ids: number[] = [];
    for (const rev of [120, 121, 122]) {
      await addCommit(rev, NO_IMPACT);
      ids.push(await addReview(rev));
    }

    for (const id of ids) expect((await p.run(id)).state).toBe('unavailable');

    // 三次都降级、三次都记账；但 admin 只被提醒一次——引擎长期不可用时刷屏等于没人看
    expect(await aiAudits()).toHaveLength(3);
    const mail = await inbox();
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ user_id: admin, level: 'alert', link: `/reviews/${ids[0]}` });
    // 三条评审各自的状态都照落（告警去重**不得**顺带吞掉状态与审计）
    for (const id of ids) expect((await reviewRow(id)).ai_state).toBe('unavailable');
  }, 120_000);

  it("项目 ai_review_enabled=false → ai_state=unavailable + ai_error='项目未启用 AI 初审'，不建评论也不告警", async () => {
    await addCommit(109, NO_IMPACT);
    const id = await addReview(109);
    await setProject({ aiEnabled: false });
    const engine = countingReviewer([]);

    const result = await processor({ engines: () => registryStub(engine) }).run(id);

    expect(result).toEqual({ state: 'unavailable', findings: 0, error: '项目未启用 AI 初审' });
    expect(engine.calls).toBe(0);
    expect(await reviewRow(id)).toMatchObject({ ai_state: 'unavailable', ai_error: '项目未启用 AI 初审' });
    expect(await comments(id)).toHaveLength(0);
    // 开关是项目自己的决定，不是故障：不该拿告警去骚扰 admin
    expect(await inbox()).toHaveLength(0);
    expect(await aiAudits()).toHaveLength(0);
  }, 120_000);

  it("评审已 unavailable（上次降级留下的）→ 重投仍会再跑一次（只对 done 早退）", async () => {
    await addCommit(110, NO_IMPACT);
    const id = await addReview(110, { aiState: 'unavailable' });
    const engine = countingReviewer([]);

    const result = await processor({ engines: () => registryStub(engine) }).run(id);

    expect(result.state).toBe('done');
    expect(engine.calls).toBe(1);
  }, 120_000);

  // —— ④ 锚点与正文的边界（DB 有 CHECK 兜底，编排必须先归一） ——

  it('Finding 的 line=null → path/line 都为 NULL（整体意见是合法值，不是缺陷）', async () => {
    await addCommit(111, NO_IMPACT);
    const id = await addReview(111);

    await processor({
      engines: () => registryStub(fakeReviewer([{ path: 'driver/a.c', line: null, severity: 'info', message: '缺测试' }])),
    }).run(id);

    expect(await comments(id)).toMatchObject([{ path: null, line: null, body: '[info] 缺测试' }]);
  }, 120_000);

  it('Finding 的 path 为空串 → 锚点整体退化成 NULL（ck_review_comments_anchor 是双向等式，只清一边会写不进去）', async () => {
    await addCommit(112, NO_IMPACT);
    const id = await addReview(112);

    const result = await processor({
      engines: () => registryStub(fakeReviewer([{ path: '', line: 9, severity: 'warn', message: '无法定位' }])),
    }).run(id);

    // 若只把 path 清成 NULL 而留下 line，PG 会拒绝这一行 ⇒ 整批判定 unavailable（这条钉住两者同空）
    expect(result.state).toBe('done');
    expect(await comments(id)).toMatchObject([{ path: null, line: null, body: '[warn] 无法定位' }]);
  }, 120_000);

  it('ReviewInput.diff 取不到（svn 不可达）→ 降级 unavailable，不写半截评论', async () => {
    await addCommit(113, NO_IMPACT);
    const id = await addReview(113);

    const result = await processor({
      loadDiff: async () => {
        throw new Error('svn E170001');
      },
    }).run(id);

    expect(result.state).toBe('unavailable');
    expect(String((await reviewRow(id)).ai_error)).toContain('svn E170001');
    expect(await comments(id)).toHaveLength(0);
  }, 120_000);

  it('评审不存在 → 直接返回不抛错，也不留下任何副作用（延迟任务可能在行被删后才炸出来）', async () => {
    await expect(processor().run(999_999_999)).resolves.toEqual({ state: 'unavailable', findings: 0 });
    expect(await inbox()).toHaveLength(0);
    expect(await aiAudits()).toHaveLength(0);
  }, 120_000);

  // —— ⑤ 与 T13 的入队接线 ——

  it('ai_review_enabled=true → review 处理器把 ai-review job 投进队列，且**不设自定义 jobId**', async () => {
    await addCommit(114, NO_IMPACT);
    // 假队列：只记调用。类型显式写出实参，才能断言「入队名/载荷/opts」三项
    const add = vi.fn(async (_name: string, _data: unknown, _opts?: unknown) => ({ id: 'fake-ai-job' }));
    const fakeQueue = { add } as unknown as Queue<AiReviewJobData>;

    const id = (await new ReviewProcessor({ ds, notify, timeoutQueue: timeoutQueue as never, aiQueue: fakeQueue }).runBatch(projectId, [114], 'b-t19-ai')).created[0];

    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0]).toBe(AI_REVIEW_JOB_NAME);
    expect(add.mock.calls[0][1]).toEqual({ reviewId: id });
    // `ai-review:<id>` 是 2 段冒号 ⇒ bullmq 抛 `Custom Id cannot contain :`。幂等由处理器
    // 的 ai_state==='done' 早退保证，不靠 jobId（同一个陷阱在本 change 已出现三次）
    expect((add.mock.calls[0][2] as { jobId?: string } | undefined)?.jobId).toBeUndefined();
  }, 120_000);

  it('真队列接受这次 add，且 job 载荷能被消费者取回（无自定义 jobId 是 bullmq 的硬约束，不是风格选择）', async () => {
    await addCommit(115, NO_IMPACT);

    const id = (await new ReviewProcessor({ ds, notify, timeoutQueue: timeoutQueue as never, aiQueue }).runBatch(projectId, [115], 'b-t19-ai-real')).created[0];

    const jobs = await aiQueue.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed']);
    const mine = jobs.filter((j) => (j.data as AiReviewJobData).reviewId === id);
    expect(mine).toHaveLength(1);
    expect(mine[0].name).toBe(AI_REVIEW_JOB_NAME);
  }, 120_000);

  it('ai-review job 入口：载荷非法直接抛错（交给 BullMQ 重试/终态化），合法载荷走处理器', async () => {
    await addCommit(116, NO_IMPACT);
    const id = await addReview(116);

    await expect(dispatchAiReviewJob(processor(), { data: { reviewId: 'not-a-number' } })).rejects.toThrow('ai-review job 载荷非法');

    const result = await dispatchAiReviewJob(processor({ engines: () => registryStub(fakeReviewer([])) }), { data: { reviewId: id } });
    expect(result).toEqual({ state: 'done', findings: 0 });
    expect((await reviewRow(id)).ai_state).toBe('done');
  }, 120_000);

  // —— ⑥ 上下文取回层：复用 T17 的解析层 + 把「格式漂移」变成生产可查 ——

  describe('createContextProvider', () => {
    /** T17 已实测固定的输出形态：Location 行 + ```c 围栏内「行号+TAB」前缀 */
    const codegraphOutput = (path: string, line: number, text: string): string =>
      `**picStore_DISK** (function)\n**Location:** ${path}:${line}\n\`\`\`c\n${line}\t${text}\n\`\`\`\n**Trail — ...**\n`;

    const inputOf = (symbols: string[]): ReviewInput => ({
      diff: [],
      context: [],
      projectId,
      impact: {
        level: 'symbol',
        computed_at: ISO,
        files: [
          {
            path: 'driver/a.c',
            level: 'symbol',
            symbols: symbols.map((name, i) => ({ name, path: 'driver/a.c', line: i + 1, kind: 'function', url: '/browse/x' })),
            callers: [],
          },
        ],
      },
    });

    /** 夹具的 productsRoot 在 beforeAll 里才生成，故这里留空、由 beforeAll 赋值 */

    it('命中符号 → 走 T17 的解析层取回片段（path/line/text 均来自 codegraph 输出，不另写一套解析）', async () => {
      const args: string[][] = [];
      const provider = createContextProvider({
        ds,
        run: async (a) => {
          args.push(a);
          return codegraphOutput('libStore/StorePicMgr.c', 513, 'int picStore_DISK(void) {');
        },
      });

      const snippets = await provider(inputOf(['picStore_DISK']), WORKDIR);

      expect(snippets).toEqual([{ path: 'libStore/StorePicMgr.c', line: 513, text: 'int picStore_DISK(void) {' }]);
      // 命令形态由 T17 的 codegraphNodeArgs 决定（复用而非重写）
      expect(args).toEqual([['node', 'picStore_DISK', '-p', WORKDIR]]);
      expect(await aiAudits()).toHaveLength(0);
    }, 120_000);

    it('格式漂移（有 Location 却没有合上的源码围栏）→ 返回 [] 但**必须写审计**（否则整条链路会静默退化成「永远没有源码」）', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const provider = createContextProvider({
          ds,
          run: async () => '**x** (function)\n**Location:** a.c:1\n（这里本该是 ```c 围栏）\n',
        });

        await expect(provider(inputOf(['x']), WORKDIR)).resolves.toEqual([]);

        // 不阻塞（已断言 []）+ 可观测（这条审计就是「有人看」的落点）
        const audits = await aiAudits();
        expect(audits).toHaveLength(1);
        expect(audits[0]).toMatchObject({ status: 'info' });
        expect(audits[0].detail).toMatchObject({ reason: 'context-unavailable', drift: 1 });
      } finally {
        warn.mockRestore();
      }
    }, 120_000);

    it('codegraph 命令失败 → 返回 [] 且同样留痕（失败与漂移要能分开看）', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const provider = createContextProvider({
          ds,
          run: async () => {
            throw new Error('codegraph node 失败（exit=1）');
          },
        });

        await expect(provider(inputOf(['x']), WORKDIR)).resolves.toEqual([]);

        const audits = await aiAudits();
        expect(audits).toHaveLength(1);
        expect(audits[0].detail).toMatchObject({ reason: 'context-unavailable', failed: 1, drift: 0 });
      } finally {
        warn.mockRestore();
      }
    }, 120_000);

    it('符号未找到（不是 codegraph 的输出）→ 返回 [] 且**不写审计**：这是正常答案，不是故障', async () => {
      const provider = createContextProvider({ ds, run: async () => 'Symbol "x" not found\n' });

      await expect(provider(inputOf(['x']), WORKDIR)).resolves.toEqual([]);

      expect(await aiAudits()).toHaveLength(0);
    }, 120_000);

    it(`最多取 ${MAX_CONTEXT_SYMBOLS} 个变更符号（每个符号一次 spawn）：不设上限会随提交规模放大`, async () => {
      const args: string[][] = [];
      const provider = createContextProvider({
        ds,
        run: async (a) => {
          args.push(a);
          return codegraphOutput('a.c', 1, 'x');
        },
      });

      await provider(inputOf(['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8']), WORKDIR);

      expect(args).toHaveLength(MAX_CONTEXT_SYMBOLS);
      expect(args.map((a) => a[1])).toEqual(['s1', 's2', 's3', 's4', 's5']);
    }, 120_000);

    it('同一符号重复出现只取一次（影响面里一个符号可能属于多个文件）', async () => {
      const args: string[][] = [];
      const provider = createContextProvider({
        ds,
        run: async (a) => {
          args.push(a);
          return codegraphOutput('a.c', 1, 'x');
        },
      });

      await provider(inputOf(['dup', 'dup']), WORKDIR);

      expect(args).toHaveLength(1);
    }, 120_000);
  });

  // —— ⑦ T18 交接②：diffBudget 必须透传到 claude-headless ——

  describe('EngineRegistry 的 diff 预算透传（T18 审查确认的真实缺口）', () => {
    const diff: DiffFile[] = [
      {
        path: 'driver/a.c',
        additions: 3,
        deletions: 0,
        hunks: [
          {
            oldStart: 1,
            oldLines: 0,
            newStart: 1,
            newLines: 3,
            lines: [
              { t: '+', s: 'int a = 1;' },
              { t: '+', s: 'int b = 2;' },
              { t: '+', s: 'int c = 3;' },
            ],
          },
        ],
      },
    ];

    it('ctx.diffBudget 小的截断更早、默认预算给全：否则部署调 KB_AI_DIFF_BUDGET 在 claude-headless 上是假的', async () => {
      const prompts: string[] = [];
      const run = async (args: string[]): Promise<string> => {
        prompts.push(args.join(' '));
        return JSON.stringify({ result: '[]' });
      };
      const registryOf = (diffBudget: number): EngineRegistry =>
        new EngineRegistry({
          workdir: join(productsRoot, 'it-t19-p', 'it-t19-main'),
          llm: null,
          contextProvider: async () => [],
          contextBudget: 8192,
          diffBudget,
          impactBudget: AI_IMPACT_DEFAULT_BUDGET,
          outputBudgetTokens: AI_OUTPUT_DEFAULT_BUDGET_TOKENS,
          requestTimeoutMs: AI_REQUEST_DEFAULT_TIMEOUT_MS,
          projectId,
          ds,
          notify: notify as unknown as EngineNotifier,
          run,
        });
      const input: ReviewInput = { diff, impact: NO_IMPACT, context: [], projectId };

      await registryOf(AI_DIFF_DEFAULT_BUDGET).get('claude-headless').review(input);
      await registryOf(40).get('claude-headless').review(input);

      const [full, squeezed] = prompts;
      expect(full).toContain('int c = 3;'); // 默认预算：三行都在
      expect(squeezed).toContain(TRUNCATION_MARK); // 小预算：确实按 ctx 的值截断
      expect(squeezed).not.toContain('int c = 3;');
    }, 120_000);
  });

  // —— ⑧ 审计与告警自身失败不得掩盖降级 ——

  it('告警面故障不吞掉降级：ai_state 与审计照落，run 不抛错', async () => {
    await addCommit(117, NO_IMPACT);
    const id = await addReview(117);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const result = await processor({
        notify: { notifyUsers: async () => { throw new Error('notify 面不可用'); } },
        engines: () => registryStub(fakeReviewer([], { review: async () => { throw new Error('引擎炸了'); } })),
      }).run(id);

      expect(result.state).toBe('unavailable');
      expect((await reviewRow(id)).ai_state).toBe('unavailable');
      expect(await aiAudits()).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  }, 120_000);

  // —— ⑨ worker 服务：终态记账 + 「交付物无人接线」防线 ——

  describe('AiReviewWorkerService', () => {
    it('终态失败补一条 ai/error 审计（处理器自己都没能记账时的最后一行线索）；评审行已删则静默', async () => {
      await addCommit(118, NO_IMPACT);
      const id = await addReview(118);
      const svc = new AiReviewWorkerService(ds, new NotifyWorkerService(ds));
      const job = (reviewId: unknown, over: { attempts?: number; attemptsMade?: number } = {}) =>
        ({ id: 'j-1', data: { reviewId }, opts: over.attempts === undefined ? {} : { attempts: over.attempts }, attemptsMade: over.attemptsMade ?? 1 }) as never;

      // 重试未耗尽：只留日志，不记账（生产端会重投）
      await svc.handleJobFailed(job(id, { attempts: 3, attemptsMade: 1 }), new Error('DB 抖动'));
      expect(await aiAudits()).toHaveLength(0);

      await svc.handleJobFailed(job(id), new Error('DB 抖动'));
      const audits = await aiAudits();
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ status: 'error' });
      expect(audits[0].detail).toMatchObject({ reason: 'ai-review-job-failed', reviewId: id });

      // 评审行不存在：没有可挂靠的项目（审计外键也会拒绝），静默返回不抛错
      await expect(svc.handleJobFailed(job(999_999_999), new Error('x'))).resolves.toBeUndefined();
      expect(await aiAudits()).toHaveLength(1);
    }, 120_000);

    it('消费端接线：app.module 登记了服务，服务真在 QUEUE_AI_REVIEW 上起 Worker（没人接线 = 静默失效）', () => {
      // 源码断言（与 review-worker.service.spec 的接线组同款，那里已说明为什么这类「交付物无人接线」
      // 要用断言钉住）：本仓已出现三次「交付物建好但没人用」——AI 初审无人消费时，
      // 评审照建、评论永不出，任何行为用例都不会变红
      expect(readFileSync(join(__dirname, '../src/app.module.ts'), 'utf8')).toMatch(/AiReviewWorkerService/);
      const src = readFileSync(join(__dirname, '../src/ai/ai-review-worker.service.ts'), 'utf8');
      expect(src).toMatch(/new Worker\(\s*QUEUE_AI_REVIEW\b/);
      expect(src).toMatch(/dispatchAiReviewJob/);
      // 队列名只允许来自 @kb/shared 常量（不得就地硬编码队列名字面量）
      expect(src).toMatch(/@kb\/shared/);
      expect(src).not.toMatch(/new (Queue|Worker)\(\s*'/);
    });
  });
});
