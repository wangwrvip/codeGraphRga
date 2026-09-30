import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { AIReviewer, Finding, ReviewInput } from '@kb/shared';
import type { DiffFile } from '@kb/shared';
import { AiReviewProcessor, type AiReviewDeps } from './ai-review.processor';
import { dispatchAiReviewJob } from './ai-review-worker.service';
import { splitIntoBatches } from './budget';
import type { EngineNotifier, EngineRegistry } from './engine-registry';

/**
 * 「换引擎重新初审」的宿主单测（fake ds / fake 引擎，不连真库；真实 PG 的编排用例
 * 见 test/ai-review.int.spec.ts，那边钉的是自动路径的落库形态，这里钉的是重跑语义）：
 *
 * ① `force` 绕过 `ai_state='done'` 幂等闸、`opts.engine` 覆盖项目配置；
 * ② 非 force 的重复投递仍早退（自动路径的幂等不因重跑面而松动）；
 * ③ writeComments 的「同引擎整组替换」：DELETE 先于插入、findings 为空也替换；
 * ④ dispatchAiReviewJob 对未知引擎名直接抛错（拼错名字悄悄换引擎会毁掉对比实验）。
 */

/** review() 那条 JOIN 投影的最小行（见 processor 的 ReviewRow） */
const baseRow = {
  id: 5,
  revision: 100,
  ai_state: 'pending' as const,
  ai_engine: 'llm-rag',
  project_id: 3,
  project_name: '单测项目',
  project_slug: 'proj',
  product_slug: 'prod',
  ai_review_enabled: true,
  impact: null,
};

const FINDINGS: Finding[] = [
  { path: 'driver/a.c', line: 9, severity: 'warn', message: '缺少返回值检查' },
  { path: 'driver/b.c', line: null, severity: 'info', message: '缺测试' },
];

interface Harness {
  deps: AiReviewDeps;
  /** ds.query 与事务内 mgr.query 的统一流水（顺序即执行顺序） */
  sqls: Array<{ sql: string; params: unknown[] }>;
  /** 实体仓储 insert 的实参（写入的评论行） */
  inserts: Array<Record<string, unknown>>;
  /** registry.probe/get 收到的引擎名（重跑要钉「这次到底用谁」） */
  requested: string[];
  /** 引擎 review 被调次数（早退路径必须为 0） */
  engineCalls: () => number;
}

/**
 * fake 注册表：`get` 回一个 engine 名**回显请求名**的 reviewer——真实注册表里
 * `reviewer.engine` 就是「这次实际用的引擎」（含回退后的名字），writeComments 按它替换旧意见。
 */
function makeHarness(row: Partial<typeof baseRow> = {}, findings: Finding[] = FINDINGS): Harness {
  const sqls: Array<{ sql: string; params: unknown[] }> = [];
  const inserts: Array<Record<string, unknown>> = [];
  const requested: string[] = [];
  let calls = 0;

  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      sqls.push({ sql, params });
      if (sql.includes('FROM reviews r')) return [{ ...baseRow, ...row }];
      if (sql.includes('count(*)')) return [{ n: 7 }];
      return [];
    }),
    transaction: vi.fn(async (fn: (mgr: unknown) => Promise<unknown>) =>
      fn({
        query: async (sql: string, params: unknown[] = []) => {
          sqls.push({ sql, params });
          return [];
        },
        getRepository: () => ({
          insert: async (entity: Record<string, unknown>) => {
            sqls.push({ sql: 'INSERT INTO review_comments', params: [entity.engine] });
            inserts.push(entity);
          },
        }),
      })),
  } as unknown as DataSource;

  const registryStub = (): EngineRegistry =>
    ({
      probe: async (name: string) => {
        requested.push(`probe:${name}`);
        return { ok: true, fallback: false };
      },
      get: (name: string) => {
        requested.push(`get:${name}`);
        const reviewer: AIReviewer = {
          engine: name,
          health: async () => true,
          review: async (_input: ReviewInput) => {
            calls += 1;
            return findings;
          },
        };
        return reviewer;
      },
    }) as unknown as EngineRegistry;

  const deps: AiReviewDeps = {
    ds,
    engines: () => registryStub(),
    contextProvider: async () => [],
    loadDiff: async () => [],
    notify: { notifyUsers: vi.fn(async () => undefined) } as unknown as EngineNotifier,
  };
  return { deps, sqls, inserts, requested, engineCalls: () => calls };
}

describe('AiReviewProcessor：换引擎重跑（force/engine 载荷）', () => {
  it('force + engine：done 闸被绕过，引擎用 opts.engine（覆盖项目配置），且 ai_engine 落的是它', async () => {
    const h = makeHarness({ ai_state: 'done', ai_engine: 'llm-rag' });
    const result = await new AiReviewProcessor(h.deps).run(5, { engine: 'claude-headless', force: true });

    expect(result).toEqual({ state: 'done', findings: FINDINGS.length });
    // 探测与取引擎都以用户指定的名字进入（项目配置的 llm-rag 不得再出现）
    expect(h.requested).toEqual(['probe:claude-headless', 'get:claude-headless']);
    expect(h.engineCalls()).toBe(1);
    // `reviews.ai_engine` 落的是本次实际使用的引擎（页面上「上次引擎」的口径）
    const setEngine = h.sqls.find((s) => s.sql.includes('UPDATE reviews SET ai_engine='));
    expect(setEngine?.params).toEqual([5, 'claude-headless']);
    // 重跑后收口仍是 done（不是 done→pending 卡死）
    expect(h.sqls.some((s) => s.sql.includes(`ai_state='done'`))).toBe(true);
  });

  it('非 force 的重复投照旧早退：引擎不调、不重置 ai_engine（自动路径幂等未被重跑面松动）', async () => {
    const h = makeHarness({ ai_state: 'done' });
    const result = await new AiReviewProcessor(h.deps).run(5);

    // findings 回报的是已落库条数（count 查询的 7），不是 0 冒充「没意见」
    expect(result).toEqual({ state: 'done', findings: 7 });
    expect(h.engineCalls()).toBe(0);
    expect(h.requested).toHaveLength(0);
    expect(h.sqls.some((s) => s.sql.includes('UPDATE reviews SET ai_engine='))).toBe(false);
    expect(h.sqls.some((s) => s.sql.includes('INSERT INTO review_comments'))).toBe(false);
  });

  it('writeComments 同引擎整组替换：DELETE(source=ai 且 engine=本次引擎) 先于插入，findings 带引擎名落库', async () => {
    const h = makeHarness();
    await new AiReviewProcessor(h.deps).run(5, { engine: 'claude-headless', force: true });

    const delIdx = h.sqls.findIndex((s) => s.sql.includes('DELETE FROM review_comments'));
    expect(delIdx).toBeGreaterThanOrEqual(0);
    // 参数钉死「只删本引擎」：另一引擎（llm-rag）的旧意见必须原样保留供对比
    expect(h.sqls[delIdx].params).toEqual([5, 'claude-headless']);
    // 替换必须先删后插（顺序反了等于先插后删，把刚写的也删掉）
    const insIdx = h.sqls.findIndex((s) => s.sql === 'INSERT INTO review_comments');
    expect(insIdx).toBeGreaterThan(delIdx);
    // 落库形态与自动路径逐字一致（source='ai'、无作者、带引擎名）
    expect(h.inserts).toHaveLength(FINDINGS.length);
    for (const row of h.inserts) {
      expect(row).toMatchObject({ reviewId: 5, source: 'ai', engine: 'claude-headless', authorId: null });
    }
  });

  it('findings 为空也执行替换：「看过了，没问题」要覆盖上一轮的结论，且同样记 done', async () => {
    const h = makeHarness({}, []);
    const result = await new AiReviewProcessor(h.deps).run(5, { engine: 'llm-rag', force: true });

    expect(result).toEqual({ state: 'done', findings: 0 });
    // 上一轮 llm-rag 的意见被清掉（DELETE 在），本轮没有新插入
    expect(h.sqls.some((s) => s.sql.includes('DELETE FROM review_comments'))).toBe(true);
    expect(h.inserts).toHaveLength(0);
    expect(h.sqls.some((s) => s.sql.includes(`ai_state='done'`))).toBe(true);
  });
});

describe('dispatchAiReviewJob：重跑载荷的入口校验', () => {
  const fakeProcessor = { run: vi.fn(async () => ({ state: 'done', findings: 0 })) } as unknown as AiReviewProcessor;

  it('未知引擎名直接抛错：拼错名字悄悄落「未知名→默认」回退会把对比实验作废', async () => {
    await expect(
      dispatchAiReviewJob(fakeProcessor, { data: { reviewId: 5, engine: 'gpt-9', force: true } }),
    ).rejects.toThrow('未知引擎 gpt-9');
  });

  it('合法重跑载荷：engine 与 force 原样传给处理器（force 只认字面 true）', async () => {
    const run = vi.fn(async () => ({ state: 'done', findings: 0 }));
    await dispatchAiReviewJob({ run } as unknown as AiReviewProcessor, {
      data: { reviewId: 5, engine: 'claude-headless', force: true },
    });
    expect(run).toHaveBeenCalledWith(5, { engine: 'claude-headless', force: true });

    // force 缺省/假值不绕幂等闸（老载荷语义逐字兼容）
    await dispatchAiReviewJob({ run } as unknown as AiReviewProcessor, { data: { reviewId: 6, force: 'yes' as never } });
    expect(run).toHaveBeenLastCalledWith(6, { engine: undefined, force: false });
  });
});

// —— ai-review-batching：大提交分批编排（design §4）——

/** 与 kb-core 测试同构的单行文件（cost = 30/个，见 budget.spec 的推导） */
const smallFile = (path: string): DiffFile => ({
  path, additions: 1, deletions: 0,
  hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [{ t: '+', s: 'x' }] }],
});

const BUDGET = '60'; // 两个 smallFile 恰好装满一批
const MAX_BATCHES = '4';

/** 分批用例 harness：diff 可控、引擎第 n 次（0-based）调用抛错；cfg 经 stubEnv 注入
 *  （processor 构造期 loadPlatformConfig 读一次；loadRepoEnv 不覆盖已设 env，stub 稳定生效） */
function makeBatchHarness(opts: { row?: Partial<typeof baseRow>; diff: DiffFile[]; failAt?: number[] }) {
  const sqls: Array<{ sql: string; params: unknown[] }> = [];
  const inserts: Array<Record<string, unknown>> = [];
  const notifyUsers = vi.fn(async () => undefined);
  let calls = 0;

  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      sqls.push({ sql, params });
      if (sql.includes('FROM reviews r')) return [{ ...baseRow, ...opts.row }];
      if (sql.includes('count(*)')) return [{ n: 7 }];
      return [];
    }),
    transaction: vi.fn(async (fn: (mgr: unknown) => Promise<unknown>) =>
      fn({
        query: async (sql: string, params: unknown[] = []) => { sqls.push({ sql, params }); return []; },
        getRepository: () => ({
          insert: async (entity: Record<string, unknown>) => {
            sqls.push({ sql: 'INSERT INTO review_comments', params: [entity.engine] });
            inserts.push(entity);
          },
        }),
      })),
  } as unknown as DataSource;

  const deps: AiReviewDeps = {
    ds,
    engines: () => ({
      probe: async () => ({ ok: true, fallback: false }),
      get: (name: string) => ({
        engine: name,
        health: async () => true,
        review: async () => {
          const index = calls++;
          if (opts.failAt?.includes(index)) throw new Error(`boom-${index}`);
          return [{ path: `f${index}.c`, line: 1, severity: 'info' as const, message: `ok-${index}` }];
        },
      }),
    }) as unknown as EngineRegistry,
    contextProvider: vi.fn(async () => []),
    loadDiff: async () => opts.diff,
    notify: { notifyUsers } as unknown as EngineNotifier,
  };
  return { deps, sqls, inserts, notifyUsers, engineCalls: () => calls };
}

/** 期望批划分直接取 kb-core 已测的装箱结果（算法正确性在 budget.spec 钉住，这里钉编排接入） */
const batchPathsOf = (diff: DiffFile[]): string[][] =>
  splitIntoBatches(diff, Number(BUDGET), Number(MAX_BATCHES)).batches.map((b) => b.map((f) => f.path));

describe('AiReviewProcessor：大提交分批（ai-review-batching）', () => {
  afterEach(() => vi.unstubAllEnvs());

  const run = (h: ReturnType<typeof makeBatchHarness>, opts?: { force?: boolean }) => {
    vi.stubEnv('KB_AI_DIFF_BUDGET', BUDGET);
    vi.stubEnv('KB_AI_REVIEW_MAX_BATCHES', MAX_BATCHES);
    return new AiReviewProcessor(h.deps).run(5, opts);
  };
  const summaryOf = (sqls: Array<{ sql: string; params: unknown[] }>, state: string) => {
    const row = sqls.find((s) => s.sql.includes(`UPDATE reviews SET ai_state='${state}'`));
    return row ? (JSON.parse(String(row.params.at(-1))) as Record<string, unknown>) : null;
  };

  it('不超阈值 → 单次路径：引擎只调 1 次、不写 ai_batch（小提交零影响，design §4.1）', async () => {
    const h = makeBatchHarness({ diff: [smallFile('a.c'), smallFile('b.c')] }); // Σ=60 ≤ 60
    const result = await run(h);
    expect(result).toEqual({ state: 'done', findings: 1 });
    expect(h.engineCalls()).toBe(1);
    expect(h.sqls.some((s) => s.sql.includes('ai_batch'))).toBe(false);
    expect(result.batches).toBeUndefined();
  });

  it('超阈值全成功 → done + ai_batch 摘要落库（合并批序 findings，一次 writeComments）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile); // → [a,b],[c,d],[e] 3 批
    const h = makeBatchHarness({ diff });
    const result = await run(h);
    expect(h.engineCalls()).toBe(3);
    expect(batchPathsOf(diff)).toHaveLength(3);
    expect(result.state).toBe('done');
    expect(result.findings).toBe(3);
    const summary = summaryOf(h.sqls, 'done');
    expect(summary).toMatchObject({ threshold: 60, maxBatches: 4, batches: 3, succeeded: 3, failed: [], uncovered: [] });
    expect(h.inserts).toHaveLength(3);
  });

  it('部分失败 → partial：成功批意见照常落库、失败批进摘要、ai_error 标注第 x/N 批', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile); // 3 批，第 2 批（index 1）失败
    const h = makeBatchHarness({ diff, failAt: [1] });
    const result = await run(h);
    expect(h.engineCalls()).toBe(3); // 失败不中断，继续下一批（编排层不重试整批）
    expect(result.state).toBe('partial');
    expect(result.findings).toBe(2);
    expect(result.error).toContain('第 2/3 批失败');
    expect(result.error).toContain('boom-1');
    const summary = summaryOf(h.sqls, 'partial');
    expect(summary).toMatchObject({ batches: 3, succeeded: 2, failed: [{ index: 1, error: 'boom-1' }] });
    expect(h.inserts).toHaveLength(2);
  });

  it("partial 不发 alert：notifyUsers 不被调用；审计 kind='ai' 落 ai-review-partial（不去重）", async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile);
    const h = makeBatchHarness({ diff, failAt: [2] });
    await run(h);
    expect(h.notifyUsers).not.toHaveBeenCalled();
    expect(h.sqls.some((s) => s.sql.includes('sync_events') && JSON.stringify(s.params).includes('ai-review-partial'))).toBe(true);
  });

  it('全部批次失败 → unavailable 走既有 degrade 收口：不落评论、告警发出（alert 语义不变）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile);
    const h = makeBatchHarness({ diff, failAt: [0, 1, 2] });
    const result = await run(h);
    expect(result.state).toBe('unavailable');
    expect(result.error).toContain('boom-0'); // 首个错误
    expect(h.inserts).toHaveLength(0);
    expect(h.notifyUsers).toHaveBeenCalledTimes(1);
    expect(h.sqls.some((s) => s.sql.includes(`ai_state='unavailable'`))).toBe(true);
  });

  it('partial 幂等早退：非 force 重复投递不重跑，回报已有条数与 state（design §4.4）', async () => {
    const h = makeBatchHarness({ row: { ai_state: 'partial' }, diff: [smallFile('a.c')] });
    const result = await run(h);
    expect(result).toEqual({ state: 'partial', findings: 7 });
    expect(h.engineCalls()).toBe(0);
  });

  it('force 重跑 partial → 放行 + 同引擎整组替换 + 批次按本次重算（场景①，不留上一轮标注）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile);
    const h = makeBatchHarness({ row: { ai_state: 'partial' }, diff });
    const result = await run(h, { force: true });
    expect(h.engineCalls()).toBe(3);
    expect(result.state).toBe('done');
    // DELETE 先于 INSERT（writeComments 整组替换语义原样），且终态 UPDATE 带 ai_batch（本次摘要）
    const delIdx = h.sqls.findIndex((s) => s.sql.includes('DELETE FROM review_comments'));
    const insIdx = h.sqls.findIndex((s) => s.sql === 'INSERT INTO review_comments');
    expect(delIdx).toBeGreaterThanOrEqual(0);
    expect(insIdx).toBeGreaterThan(delIdx);
    expect(summaryOf(h.sqls, 'done')).toMatchObject({ batches: 3, succeeded: 3 });
  });

  it('批数达上限 → 只跑前 N 批，uncovered 路径落摘要（页面可见，不静默丢）', async () => {
    vi.stubEnv('KB_AI_REVIEW_MAX_BATCHES', '2');
    vi.stubEnv('KB_AI_DIFF_BUDGET', BUDGET);
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile); // 上限 2 → [a,b],[c,d]，e 未覆盖
    const h = makeBatchHarness({ diff });
    const result = await new AiReviewProcessor(h.deps).run(5);
    expect(h.engineCalls()).toBe(2);
    expect(result.state).toBe('done');
    expect(summaryOf(h.sqls, 'done')).toMatchObject({ batches: 2, succeeded: 2, uncovered: ['e.c'] });
  });

  it('contextProvider 每批独立调用，收到的 diff 就是该批文件（切片跟随，design §4.2）', async () => {
    const diff = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(smallFile);
    const h = makeBatchHarness({ diff });
    await run(h);
    const provider = h.deps.contextProvider as ReturnType<typeof vi.fn>;
    expect(provider).toHaveBeenCalledTimes(3);
    const batch0 = (provider.mock.calls[0][0] as { diff: DiffFile[] }).diff.map((f) => f.path);
    expect(batch0).toEqual(['a.c', 'b.c']);
  });
});
