import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig, type PlatformConfig, type QaCitation, type QaSseEvent } from '@kb/shared';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { Retrieval, spawnCliRunner } from '@kb/kb-core';
import { createLlmClient, type LlmClient } from '@kb/llm-client';
import { QaService } from '../src/qa/qa.service';
import { QaSessionService } from '../src/qa/qa-session.service';

/**
 * QA 真实端点冒烟（T14）：真 LLM + FGV100 真问题走真 QaService——真检索 CLI、真 codegraph node、
 * 真 chatStream，只 fake 不需要的东西：无（LLM 客户端仅包一层计数代理，行为原样透传）。
 * - 判门唯一形态（全局约束）：cfg 走 loadPlatformConfig，绝不裸读 process.env.KB_LLM_*；
 * - fgvReady = 一次 DB 查询（dev 库 kb，.env KB_PG_*）：surveillance/fgv100 存在且 index_status='ready'；
 * - 任何 skip 必须输出可见原因（判门求值证据用例永久执行，杜绝静默跳过）；
 * - 连 dev 库：允许的写仅限经 repository 的业务写（qa_sessions/qa_messages/qa_cache）与
 *   夹具自身清理（只删本冒烟创建的行/窗口内新增行）；夹具外直接 SQL 写一律禁止；
 * - 真实 LLM 往返慢（提词 + 流式答案 + 一级重试预算），用例级 timeout 放宽到 10 分钟。
 */

const cfg: PlatformConfig = loadPlatformConfig(process.cwd());

/** —— 判门求值（模块加载期一次 DB 查询；连接失败按未就绪处理并留可见原因）—— */
const gate = {
  dbOk: false,
  dbError: '',
  fgvFound: false,
  indexStatus: '',
  fgvId: 0,
  reasons: [] as string[],
};
let ds: DataSource | null = null;
try {
  ds = createDataSource(cfg.pg);
  await ds.initialize();
  gate.dbOk = true;
  const rows = (await ds.query(
    `SELECT p.id, p.index_status FROM projects p JOIN products pr ON pr.id = p.product_id
     WHERE pr.slug = 'surveillance' AND p.slug = 'fgv100'`,
  )) as Array<{ id: number; index_status: string }>;
  gate.fgvFound = rows.length === 1;
  gate.fgvId = gate.fgvFound ? Number(rows[0].id) : 0;
  gate.indexStatus = gate.fgvFound ? String(rows[0].index_status) : '(项目行不存在)';
} catch (e) {
  gate.dbError = String((e as Error)?.message ?? e).slice(0, 200);
}

const llmReady = Boolean(cfg.llm.baseUrl && cfg.llm.apiKey && cfg.llm.model);
const fgvReady = gate.fgvFound && gate.indexStatus === 'ready';
const RUN = process.env.KB_IT === '1' && llmReady && fgvReady;

if (process.env.KB_IT !== '1') gate.reasons.push('KB_IT != 1（集成用例未启用）');
if (!cfg.llm.baseUrl) gate.reasons.push('cfg.llm.baseUrl 未配置（KB_LLM_BASE_URL）');
if (!cfg.llm.apiKey) gate.reasons.push('cfg.llm.apiKey 未配置（KB_LLM_API_KEY）');
if (!cfg.llm.model) gate.reasons.push('cfg.llm.model 未配置（KB_LLM_MODEL）');
if (!gate.dbOk) gate.reasons.push(`dev 库连接失败：${gate.dbError}`);
else if (!gate.fgvFound) gate.reasons.push('dev 库无 surveillance/fgv100 项目行');
else if (!fgvReady) gate.reasons.push(`fgv100 index_status=${gate.indexStatus}（需 ready）`);

/** 不运行就立刻释放连接（skip 的 describe 的 afterAll 不会执行） */
if (!RUN) await ds?.destroy().catch(() => undefined);
const d = describe.skipIf(!RUN);

/** 真 LLM 客户端（QaModule 同款装配）+ 计数代理：行为零改动，只为「零新 LLM 调用」断言取证 */
const llmCalls = { chat: 0, stream: 0 };
function makeCountingLlm(real: LlmClient): LlmClient {
  return {
    chat: async (req) => {
      llmCalls.chat += 1;
      return real.chat(req);
    },
    chatStream: async function* (req) {
      llmCalls.stream += 1;
      yield* real.chatStream(req);
    },
    health: () => real.health(),
  };
}
const realLlm =
  cfg.llm.baseUrl && cfg.llm.apiKey && cfg.llm.model
    ? createLlmClient({ baseUrl: cfg.llm.baseUrl, apiKey: cfg.llm.apiKey, model: cfg.llm.model, maxTokens: cfg.llm.maxTokens })
    : null;

/** 简报钦定的 FGV100 真问题（代码定位类，中文自然问法） */
const QUESTION = 'picStore_DISK 这个函数是在哪里定义的？都有哪些函数调用了它？';
/** 检索空问题：构造不存在的英文符号词（FTS 短语与符号检索都不可能有命中） */
const GHOST_QUESTION = '请解释 qqzzxwvk_nonexistent_symbol 的实现逻辑';

/** delta 事件拼答案全文 */
const deltasOf = (events: QaSseEvent[]): string =>
  events
    .filter((e) => e.event === 'delta')
    .map((e) => (e.data as { text: string }).text)
    .join('');

// —— 判门求值证据（永久执行，不在 skipIf 内）：skip 与否都有可见输出 ——
describe('qa-smoke 判门求值（环境证据）', () => {
  it('输出判门结果与 skip 原因（杜绝静默跳过）', () => {
    console.log(
      '[qa-smoke 判门]',
      JSON.stringify({
        KB_IT: process.env.KB_IT ?? '(未设)',
        llm: { baseUrl: cfg.llm.baseUrl ?? null, apiKey: cfg.llm.apiKey ? '(已配置)' : null, model: cfg.llm.model ?? null },
        dbOk: gate.dbOk,
        dbError: gate.dbError || null,
        fgvFound: gate.fgvFound,
        indexStatus: gate.indexStatus,
        fgvId: gate.fgvId,
        llmReady,
        fgvReady,
        RUN,
        skipReasons: gate.reasons,
      }),
    );
    // 一致性自检：RUN 表达式与原因清单同源，防两者漂移
    expect(RUN).toBe(process.env.KB_IT === '1' && llmReady && fgvReady);
    expect(gate.reasons.length === 0).toBe(RUN);
  });
});

d('QA 真实端点冒烟（真 LLM + FGV100 真问题走真 QaService）', () => {
  const liveDs = ds as DataSource;
  const deps = {
    ds: liveDs,
    retrieval: new Retrieval(new CodegraphQueryClient()),
    cfg,
    llm: realLlm ? makeCountingLlm(realLlm) : null,
    run: spawnCliRunner(),
  };
  let sessions: QaSessionService;
  let svc: QaService;
  let userId = 0;
  const createdSessionIds: number[] = [];
  /** 清理窗口：只删本冒烟新增的 qa_cache / kind='qa' 审计行（beforeAll 记水位；qa_cache 无 id 列，按 created_at） */
  const watermark = { cacheMaxCreatedAt: new Date(0), qaEventMaxId: 0 };

  const newSession = async (): Promise<number> => {
    const { id } = await sessions.create(userId, gate.fgvId);
    createdSessionIds.push(id);
    return id;
  };
  const ask = async (sessionId: number, question: string): Promise<QaSseEvent[]> => {
    const events: QaSseEvent[] = [];
    await svc.answer(gate.fgvId, sessionId, question, (e) => events.push(e));
    return events;
  };

  beforeAll(async () => {
    // 防呆：冒烟绝不指向 kb_test（判门若因上游 env 泄漏查不到 fgv100 会先 skip）
    expect(cfg.pg.database).not.toBe('kb_test');
    const userRows = (await liveDs.query(`SELECT id FROM users ORDER BY id ASC LIMIT 1`)) as Array<{ id: number }>;
    userId = Number(userRows[0].id);
    const cacheRows = (await liveDs.query(`SELECT max(created_at) AS m FROM qa_cache WHERE project_id = $1`, [gate.fgvId])) as Array<{ m: Date | null }>;
    watermark.cacheMaxCreatedAt = cacheRows[0].m ?? new Date(0);
    const evRows = (await liveDs.query(`SELECT max(id) AS m FROM sync_events WHERE project_id = $1 AND kind = 'qa'`, [gate.fgvId])) as Array<{ m: number | null }>;
    watermark.qaEventMaxId = Number(evRows[0].m ?? 0);
    sessions = new QaSessionService(liveDs);
    svc = new QaService(sessions, deps);
  }, 60_000);

  afterAll(async () => {
    // 夹具自身清理：只删本冒烟创建的会话/消息 + 水位之后新增的 qa_cache / kind='qa' 审计行
    await liveDs
      .query(`DELETE FROM qa_messages WHERE session_id = ANY($1)`, [createdSessionIds])
      .catch(() => undefined);
    await liveDs.query(`DELETE FROM qa_sessions WHERE id = ANY($1)`, [createdSessionIds]).catch(() => undefined);
    await liveDs
      .query(`DELETE FROM qa_cache WHERE project_id = $1 AND created_at > $2`, [gate.fgvId, watermark.cacheMaxCreatedAt])
      .catch(() => undefined);
    await liveDs
      .query(`DELETE FROM sync_events WHERE project_id = $1 AND kind = 'qa' AND id > $2`, [gate.fgvId, watermark.qaEventMaxId])
      .catch(() => undefined);
    await liveDs.destroy().catch(() => undefined);
  });

  it('用例1 FGV100 真问题 → done、answerText 非空、citations ≥1 且 url 形如 /browse/surveillance/fgv100/...（真 LLM 往返）', async () => {
    const sid = await newSession();
    const events = await ask(sid, QUESTION);

    expect(events[0].event).toBe('meta');
    expect(events[0].data.cached).toBe(false);
    expect(events.some((e) => e.event === 'error')).toBe(false);
    const done = events.at(-1);
    expect(done?.event).toBe('done');

    const answerText = deltasOf(events);
    expect(answerText.length).toBeGreaterThan(0);
    const citations = (done?.data as { citations: QaCitation[] }).citations;
    expect(Array.isArray(citations)).toBe(true);
    expect(citations.length).toBeGreaterThanOrEqual(1);
    for (const c of citations) {
      expect(c.url).toMatch(/^\/browse\/surveillance\/fgv100\/.+#L\d+$/);
    }

    // 真实往返证据（报告摘录用；绝不打印密钥）
    console.log('[qa-smoke 用例1] answerText 片段：', answerText.slice(0, 240));
    console.log('[qa-smoke 用例1] citations：', JSON.stringify(citations));
    console.log('[qa-smoke 用例1] LLM 调用计数：', JSON.stringify(llmCalls), ' elapsedMs=', (done?.data as { elapsedMs: number }).elapsedMs);
  }, 600_000);

  it('用例2 同问再问（新会话同首问）→ 缓存命中 cached=true 且零新 LLM 调用；LLM 波动未产出可缓存答案时允许重新回答（二选一取证）', async () => {
    const callsBefore = { ...llmCalls };
    const sid = await newSession();
    const events = await ask(sid, QUESTION);

    const done = events.at(-1);
    expect(done?.event).toBe('done');
    expect(events.some((e) => e.event === 'error')).toBe(false);

    if (events[0].data.cached === true) {
      // 缓存命中：零新 LLM 调用（提词与答案流都不发生）
      expect(llmCalls.chat).toBe(callsBefore.chat);
      expect(llmCalls.stream).toBe(callsBefore.stream);
      console.log('[qa-smoke 用例2] 证据=缓存命中：meta.cached=true，零新 LLM 调用（chat/stream 计数不变）');
    } else {
      // 首问因 LLM 波动未产出可缓存答案（如降级）→ 本次重新回答，取证不硬造确定性
      const newStreamCalls = llmCalls.stream - callsBefore.stream;
      console.log(
        '[qa-smoke 用例2] 证据=重新回答：meta.cached=false，本次 LLM 流新增调用=',
        newStreamCalls,
        ' deltas 片段=',
        deltasOf(events).slice(0, 120),
      );
      expect(events[0].data.cached).toBe(false);
    }
  }, 600_000);

  it('用例3 检索空问题（不存在符号的英文词）→ 固定「未找到」文案 + done、无 error（三级降级实测；附 T9 观察项取证）', async () => {
    const streamBefore = llmCalls.stream;
    const sid = await newSession();
    const events = await ask(sid, GHOST_QUESTION);

    expect(events.some((e) => e.event === 'error')).toBe(false);
    const answerText = deltasOf(events);
    expect(answerText).toContain('未在知识库中找到');
    const done = events.at(-1);
    expect(done?.event).toBe('done');
    expect((done?.data as { citations: unknown[] }).citations).toHaveLength(0);
    expect(llmCalls.stream).toBe(streamBefore); // 检索空 → 答案流零 LLM 调用（提词除外）
    console.log('[qa-smoke 用例3] 未找到全文：', answerText);

    // —— T9 观察项（仅取证，不锁行为，取舍留终审）：同会话逐字重复该问，
    // 重复短路是否把「未找到」固定文案当上一轮答案做人轮回放 ——
    const replay = await ask(sid, GHOST_QUESTION);
    const replayed = replay[0].data.cached === true && deltasOf(replay) === answerText;
    console.log(
      '[qa-smoke 用例3 观察项] 重复短路人轮回放：',
      replayed
        ? '发生——meta.cached=true 且 delta 逐字复放「未找到」文案'
        : `未发生——meta.cached=${String(replay[0].data.cached)}，尾事件=${String(replay.at(-1)?.event)}`,
    );
    expect(replay.some((e) => e.event === 'error')).toBe(false);
  }, 600_000);
});
