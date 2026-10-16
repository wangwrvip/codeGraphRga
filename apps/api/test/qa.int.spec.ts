import 'reflect-metadata';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import session from 'express-session';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { SESSION_TTL_MS, loadPlatformConfig, type PlatformConfig } from '@kb/shared';
import type { CliRunner, Retrieval } from '@kb/kb-core';
import type { LlmChatRequest, LlmClient } from '@kb/llm-client';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '../src/bootstrap/data-source.provider';
import { PgSessionStore } from '../src/auth/pg-session.store';
import { QA_ANSWER_DEPS } from '../src/qa/qa.service';
import { QaConcurrency } from '../src/qa/qa-concurrency';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * QA 编排端到端（集成，T9——本 change 最重的证据面）。LLM/检索面全部 fake：
 * - fake LLM 记录 chat/chatStream 调用次数与 sessionId（重复短路/缓存命中/一级重试断言靠它）；
 * - fake retrieval 提供 symbol/full/callers 三路 canned 命中，emptyRetrieval 翻转「未找到」；
 * - fake CliRunner 产出固定 codegraph node markdown（截断用例切大源码）。
 * SSE 断言方式：supertest 收完整响应体后按 event: 行解析。
 * 隔离：每个用例自建独立项目（缓存键含 projectId，互不串扰）与会话。
 */

/** SSE 响应体 → 事件帧数组（event: 行 + data: 行，空行分帧） */
interface SseFrame {
  event: string;
  data: Record<string, unknown>;
}
function parseSse(text: string): SseFrame[] {
  return text
    .split('\n\n')
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? '';
      const dataLine = /^data: (.*)$/m.exec(block)?.[1] ?? '{}';
      return { event, data: JSON.parse(dataLine) as Record<string, unknown> };
    });
}

/** 默认答案句：第一句无标记放行，第二句带已知符号标记（换 citation 事件） */
const DEFAULT_SENTENCES = ['这是关于采集流程的回答。', '核心实现见 [[picStore_DISK]]。'];

/** fake 状态面：beforeEach 统一复位，各用例按需翻转 */
const fake = {
  chatCalls: 0,
  streamCalls: 0,
  sessionIds: [] as string[],
  chatMode: 'ok' as 'ok' | 'bad',
  streamFailures: 0,
  emptyRetrieval: false,
  bigSource: false,
  sentences: DEFAULT_SENTENCES,
  reset(): void {
    this.chatCalls = 0;
    this.streamCalls = 0;
    this.sessionIds = [];
    this.chatMode = 'ok';
    this.streamFailures = 0;
    this.emptyRetrieval = false;
    this.bigSource = false;
    this.sentences = DEFAULT_SENTENCES;
    testCfg.qa.contextBudget = 8192;
  },
};

const fakeLlm: LlmClient = {
  chat: async () => {
    fake.chatCalls += 1;
    return fake.chatMode === 'bad' ? '这不是 JSON 数组' : JSON.stringify(['picStore', 'store']);
  },
  chatStream: async function* (req: LlmChatRequest) {
    fake.streamCalls += 1;
    fake.sessionIds.push(req.sessionId ?? '');
    if (fake.streamCalls <= fake.streamFailures) throw new Error('模拟网络错误');
    for (const s of fake.sentences) yield s;
  },
  health: async () => true,
};

const SYMBOL_HIT = { name: 'picStore_DISK', kind: 'function', path: 'libStore/StorePicMgr.c', line: 513, endLine: 520, language: 'c', score: 3 };
const FTS_HIT = { name: 'store_init', kind: 'function', path: 'libStore/init.c', line: 11 };

/** fake 检索面：符号/全文两路 canned 命中 + callers 固定一条；emptyRetrieval 翻转为全空 */
const fakeRetrieval = {
  symbolSearch: async (_pid: number, _wd: string, q: string) =>
    !fake.emptyRetrieval && q.includes('picStore') ? [SYMBOL_HIT] : [],
  fullTextSearch: (_pid: number, _db: string, q: string) =>
    !fake.emptyRetrieval && q.includes('store') ? [FTS_HIT] : [],
  callers: async () => (fake.emptyRetrieval ? [] : [{ name: 'picStoreFromFile', kind: 'function', path: 'libStore/StorePicMgr.c', line: 583 }]),
} as unknown as Retrieval;

/** fake CliRunner：codegraph node 的 markdown 固定产物；bigSource 时塞 600 字符体量（截断用例） */
const fakeRun: CliRunner = async (args) => {
  if (args[0] !== 'node') throw new Error('意外命令：' + String(args[0]));
  const symbol = String(args[1] ?? '');
  const body = fake.bigSource ? `int ${symbol}(void) { ${'x'.repeat(600)} }` : `int ${symbol}(void) { return 0; }`;
  return ['**' + symbol + '** (function)', '**Location:** libStore/StorePicMgr.c:513', '```c', '513\t' + body, '```', ''].join('\n');
};

/** deps.cfg 引用的可变配置：截断用例把 contextBudget 调小，其余用例保持默认 8192 */
const baseCfg = loadPlatformConfig(process.cwd());
const testCfg: PlatformConfig = { ...baseCfg, qa: { ...baseCfg.qa, contextBudget: 8192 } };

d('QA 编排与 SSE 端点（集成）', () => {
  let app: INestApplication;
  let ds: DataSource;
  let cookieA: string; // 主用户 it-t9-a
  let cookieB: string; // 他人用户 it-t9-b
  const tmp = mkdtempSync(join(tmpdir(), 'kb-qa-'));
  const productSlug = 'it-t9';
  let caseNo = 0;

  const makeProject = async (): Promise<number> => {
    caseNo += 1;
    const slug = `it-t9-case${caseNo}`;
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, $2, 'x', 'file:///tmp/kb-qa-fake', 'ready', 'ready' FROM products WHERE slug=$1`,
      [productSlug, slug],
    );
    const id = (await ds.query(`SELECT id FROM projects WHERE slug=$1`, [slug]))[0].id as number;
    // group-project-access：POST /qa/sessions 与 POST projects/:id/qa 要求项目可见——
    // 本 spec 两个 user（it-t9-a / it-t9-b）都要能建会话/问答
    await ds.query(
      `INSERT INTO project_user_access (project_id, user_id)
       SELECT $1, id FROM users WHERE username IN ('it-t9-a', 'it-t9-b') ON CONFLICT DO NOTHING`,
      [id],
    );
    const workdir = join(tmp, productSlug, slug);
    mkdirSync(join(workdir, '.codegraph'), { recursive: true });
    writeFileSync(join(workdir, '.codegraph', 'codegraph.db'), 'fake');
    writeFileSync(join(workdir, 'README.md'), '测试项目 README');
    return id;
  };

  const disableProject = async (projectId: number): Promise<void> => {
    await ds.query(`UPDATE projects SET disabled_at = now() WHERE id = $1`, [projectId]);
  };

  const createSession = async (projectId: number, cookie: string): Promise<number> => {
    const r = await request(app.getHttpServer()).post('/qa/sessions').set('Cookie', cookie).send({ projectId });
    expect(r.status).toBe(201);
    return r.body.id as number;
  };

  const ask = (projectId: number, sessionId: number, question: string, cookie: string) =>
    request(app.getHttpServer()).post(`/projects/${projectId}/qa`).set('Cookie', cookie).send({ sessionId, question });

  const askParsed = async (
    projectId: number,
    sessionId: number,
    question: string,
    cookie: string,
  ): Promise<SseFrame[]> => {
    const r = await ask(projectId, sessionId, question, cookie);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('text/event-stream');
    return parseSse(r.text);
  };

  beforeAll(async () => {
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp; // QA 对工作副本只读（README），绝不写真实 products/
    process.env.KB_MASTER_KEY = Buffer.alloc(32, 13).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    const bcrypt = (await import('bcryptjs')).default;
    const hash = await bcrypt.hash('pw9', 4);
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES ('it-t9-a', $1, 'user'), ('it-t9-b', $1, 'user')
       ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [hash],
    );

    await ds.query(`INSERT INTO products (slug, name) VALUES ($1, 'x') ON CONFLICT DO NOTHING`, [productSlug]);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(QA_ANSWER_DEPS)
      .useFactory({
        factory: (depsDs: DataSource) => ({ ds: depsDs, retrieval: fakeRetrieval, cfg: testCfg, llm: fakeLlm, run: fakeRun }),
        inject: [DATA_SOURCE],
      })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.use(session({
      name: 'kbsid', secret: 'it-secret', resave: false, saveUninitialized: false, rolling: true,
      store: new PgSessionStore(app.get<DataSource>(DATA_SOURCE)), cookie: { httpOnly: true, sameSite: 'lax', maxAge: SESSION_TTL_MS },
    }));
    await app.init();

    const login = async (username: string): Promise<string> => {
      const r = await request(app.getHttpServer()).post('/auth/login').send({ username, password: 'pw9' });
      return r.headers['set-cookie'][0].split(';')[0];
    };
    cookieA = await login('it-t9-a');
    cookieB = await login('it-t9-b');
  }, 180_000);

  beforeEach(() => {
    fake.reset();
  });

  afterAll(async () => {
    const projects = await ds?.query(`SELECT id FROM projects WHERE slug LIKE 'it-t9-case%'`).catch(() => [] as Array<{ id: number }>);
    const ids = (projects ?? []).map((p) => p.id);
    if (ids.length > 0) {
      await ds?.query(`DELETE FROM qa_messages WHERE session_id IN (SELECT id FROM qa_sessions WHERE project_id = ANY($1))`, [ids]).catch(() => undefined);
      await ds?.query(`DELETE FROM qa_sessions WHERE project_id = ANY($1)`, [ids]).catch(() => undefined);
      await ds?.query(`DELETE FROM qa_cache WHERE project_id = ANY($1)`, [ids]).catch(() => undefined);
      await ds?.query(`DELETE FROM sync_events WHERE project_id = ANY($1) AND kind = 'qa'`, [ids]).catch(() => undefined);
      await ds?.query(`DELETE FROM projects WHERE id = ANY($1)`, [ids]).catch(() => undefined);
    }
    await ds?.query(`DELETE FROM products WHERE slug = $1`, [productSlug]).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username IN ('it-t9-a','it-t9-b')`).catch(() => undefined);
    rmSync(tmp, { recursive: true, force: true });
    await app?.close();
    await ds?.destroy();
  });

  it('用例1 缓存命中：不同会话同首问两次 → 第二次 meta.cached=true 且 fake chatStream 调用次数仍为 1', async () => {
    const projectId = await makeProject();
    const s1 = await createSession(projectId, cookieA);
    const s2 = await createSession(projectId, cookieA);
    const question = 'picStore 的 store 实现在哪';

    const first = await askParsed(projectId, s1, question, cookieA);
    expect(first[0].event).toBe('meta');
    expect(first[0].data.cached).toBe(false);
    expect(fake.streamCalls).toBe(1);

    const second = await askParsed(projectId, s2, question, cookieA);
    expect(second[0].event).toBe('meta');
    expect(second[0].data.cached).toBe(true);
    const done = second.find((f) => f.event === 'done');
    expect(done?.data.cached).toBe(true);
    expect(fake.streamCalls).toBe(1); // 回放零 LLM
    const cacheRows = await ds.query(`SELECT key, answer FROM qa_cache WHERE project_id=$1`, [projectId]);
    expect(cacheRows).toHaveLength(1);
  });

  it('用例2 指纹隔离：同会话问 A、B 后再问 A → 仍产生新 LLM 调用（指纹含历史）', async () => {
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    await askParsed(projectId, sid, 'picStore 相关有什么', cookieA);
    await askParsed(projectId, sid, 'store 的初始化流程', cookieA);
    expect(fake.streamCalls).toBe(2);
    // 再问 A：历史指纹已变（含 A/B 两轮），缓存键必 miss → 新 LLM 调用
    await askParsed(projectId, sid, 'picStore 相关有什么', cookieA);
    expect(fake.streamCalls).toBe(3);
  });

  it('用例3 重复短路：同会话连续逐字同问 → 第二次零 LLM 调用、delta 回放上一轮文本、done.cached=true', async () => {
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const question = 'picStore 的 store 实现在哪';

    const first = await askParsed(projectId, sid, question, cookieA);
    const firstDeltas = first.filter((f) => f.event === 'delta').map((f) => f.data.text as string).join('');
    const firstCalls = { chat: fake.chatCalls, stream: fake.streamCalls };
    expect(firstCalls.stream).toBe(1);

    const second = await askParsed(projectId, sid, question, cookieA);
    expect(second[0].event).toBe('meta');
    expect(second[0].data.cached).toBe(true);
    const secondDeltas = second.filter((f) => f.event === 'delta').map((f) => f.data.text as string).join('');
    expect(secondDeltas).toBe(firstDeltas);
    expect(second.find((f) => f.event === 'done')?.data.cached).toBe(true);
    expect(fake.chatCalls).toBe(firstCalls.chat); // 提词也零调用
    expect(fake.streamCalls).toBe(firstCalls.stream);
  });

  it('用例4 一级重试：chatStream 第 1 次抛错第 2 次成功 → 回答正常；两次调用的 sessionId 不同', async () => {
    fake.streamFailures = 1;
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, 'picStore 在哪', cookieA);

    expect(fake.streamCalls).toBe(2);
    expect(fake.sessionIds).toHaveLength(2);
    expect(fake.sessionIds[0]).not.toBe(fake.sessionIds[1]); // 重试用新 sessionId
    expect(frames.some((f) => f.event === 'error')).toBe(false);
    expect(frames.some((f) => f.event === 'degraded')).toBe(false);
    expect(frames[0].event).toBe('meta');
    expect(frames.at(-1)?.event).toBe('done');
    const deltas = frames.filter((f) => f.event === 'delta').map((f) => f.data.text as string).join('');
    // T8 锁定语义：命中句的 [[标记]] 替换为空——符号名本体随标记一起消失，可点定位走 citation 事件
    expect(deltas).toBe('这是关于采集流程的回答。核心实现见 。');
    expect(frames.some((f) => f.event === 'citation' && (f.data as { symbol: string }).symbol === 'picStore_DISK')).toBe(true);
  });

  it('用例5 二级降级：chatStream 两次都抛错 → degraded 事件含 hits（url 形如 /browse/...）、qa_messages.degraded=true、无缓存行', async () => {
    fake.streamFailures = 2;
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, 'picStore 在哪', cookieA);

    const degraded = frames.find((f) => f.event === 'degraded');
    expect(degraded).toBeTruthy();
    const hits = degraded?.data.hits as Array<{ url: string; name: string }>;
    expect(Array.isArray(hits)).toBe(true);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].url).toMatch(/^\/browse\//);
    expect(frames.at(-1)?.event).toBe('done'); // 降级是正常终态，不走 error
    expect(frames.some((f) => f.event === 'error')).toBe(false);
    const deltas = frames.filter((f) => f.event === 'delta').map((f) => f.data.text as string).join('');
    expect(deltas).toContain('AI 回答暂不可用');

    const msgs = await ds.query(
      `SELECT degraded, cached FROM qa_messages WHERE session_id=$1 AND role='assistant' ORDER BY id DESC LIMIT 1`,
      [sid],
    );
    expect(msgs[0].degraded).toBe(true);
    expect(msgs[0].cached).toBe(false);
    const cacheRows = await ds.query(`SELECT key FROM qa_cache WHERE project_id=$1`, [projectId]);
    expect(cacheRows).toHaveLength(0); // degraded=true 不写缓存
  });

  it('用例6 三级「未找到」：fake 检索返回空 → delta 固定文案 + done，答案流零 LLM 调用、无 error 事件', async () => {
    fake.emptyRetrieval = true;
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, '完全不存在的东西', cookieA);

    expect(frames.some((f) => f.event === 'error')).toBe(false);
    const deltas = frames.filter((f) => f.event === 'delta').map((f) => f.data.text as string).join('');
    expect(deltas).toContain('未在知识库中找到');
    expect(frames.at(-1)?.event).toBe('done');
    expect(fake.streamCalls).toBe(0); // 检索空 → 不调答案 LLM（提词已在前面完成）
    expect(fake.chatCalls).toBe(1);
    // 未找到不写缓存（简报步骤 12 只覆盖正常终态；空结果不进缓存）
    const cacheRows = await ds.query(`SELECT key FROM qa_cache WHERE project_id=$1`, [projectId]);
    expect(cacheRows).toHaveLength(0);
  });

  it('用例7 引用剥离：fake 流输出含已知与未知符号混合句 → delta 无未知符号句、notice、done.stripped≥1、citations 落库', async () => {
    fake.sentences = ['命中 [[picStore_DISK]] 的实现。', '另有 [[ghostSym]] 的细节。'];
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, 'picStore 在哪', cookieA);

    const deltas = frames.filter((f) => f.event === 'delta').map((f) => f.data.text as string).join('');
    expect(deltas).not.toContain('ghostSym'); // 未定位句被整句剥离
    // T8 锁定语义：命中句的 [[picStore_DISK]] 替换为空（符号名随标记消失），定位信息走 citation 事件
    expect(deltas).toBe('命中  的实现。');
    const citation = frames.find((f) => f.event === 'citation');
    expect(citation?.data.symbol).toBe('picStore_DISK');
    const notice = frames.find((f) => f.event === 'notice');
    expect(notice?.data.kind).toBe('stripped-sentence');
    expect(notice?.data.symbol).toBe('ghostSym');
    const done = frames.find((f) => f.event === 'done');
    expect(Number(done?.data.stripped)).toBeGreaterThanOrEqual(1);

    const msg = (
      await ds.query(
        `SELECT citations FROM qa_messages WHERE session_id=$1 AND role='assistant' ORDER BY id DESC LIMIT 1`,
        [sid],
      )
    )[0];
    expect(msg.citations).toEqual([{ symbol: 'picStore_DISK', url: expect.stringContaining('/browse/it-t9/'), line: 513 }]);
    expect(done?.data.citations).toEqual(msg.citations);
  });

  it('用例8 截断标注：小预算 + 大源码 → notice{kind:truncated-context}', async () => {
    fake.bigSource = true;
    testCfg.qa.contextBudget = 300; // 预算收紧到装不下 600 字符源码
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, 'picStore 在哪', cookieA);

    const notice = frames.find((f) => f.event === 'notice' && f.data.kind === 'truncated-context');
    expect(notice).toBeTruthy();
    expect(frames.at(-1)?.event).toBe('done');
  });

  it('用例9 会话 CRUD：创建/列表（本人倒序）/详情含 messages/删除；他人会话 → 404；未登录 → 401', async () => {
    const projectId = await makeProject();
    const s1 = await createSession(projectId, cookieA);
    const s2 = await createSession(projectId, cookieA);

    const list = await request(app.getHttpServer()).get(`/qa/sessions?projectId=${projectId}`).set('Cookie', cookieA);
    expect(list.status).toBe(200);
    expect(list.body.map((x: { id: number }) => x.id)).toEqual([s2, s1]); // id 倒序

    await askParsed(projectId, s1, 'picStore 在哪', cookieA);
    const detail = await request(app.getHttpServer()).get(`/qa/sessions/${s1}`).set('Cookie', cookieA);
    expect(detail.status).toBe(200);
    expect(detail.body.session.id).toBe(s1);
    expect(detail.body.session.title).toBe('picStore 在哪'); // 首问成标题
    expect(detail.body.messages).toHaveLength(2); // user + assistant
    expect(detail.body.messages[0].role).toBe('user');
    expect(detail.body.messages[1].role).toBe('assistant');

    const del = await request(app.getHttpServer()).delete(`/qa/sessions/${s2}`).set('Cookie', cookieA);
    expect(del.status).toBe(204);
    const gone = await request(app.getHttpServer()).get(`/qa/sessions/${s2}`).set('Cookie', cookieA);
    expect(gone.status).toBe(404);

    const other = await request(app.getHttpServer()).get(`/qa/sessions/${s1}`).set('Cookie', cookieB);
    expect(other.status).toBe(404); // 不泄露存在性

    expect((await request(app.getHttpServer()).get(`/qa/sessions?projectId=${projectId}`)).status).toBe(401);
    expect((await request(app.getHttpServer()).post('/qa/sessions').send({ projectId })).status).toBe(401);
  });

  it('用例10 并发 429：槽位被其他用户占满 → SSE 端点在 flush 之前返回 429 JSON', async () => {
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const guard = app.get(QaConcurrency);
    const releases = [0, 1, 2, 3].map((i) => guard.acquire(99_000_000 + i)); // 4 个异已用户占满全局槽
    try {
      const r = await ask(projectId, sid, 'picStore 在哪', cookieA);
      expect(r.status).toBe(429);
      expect(r.headers['content-type']).toContain('application/json');
      expect(typeof r.body.message).toBe('string');
      expect(fake.streamCalls).toBe(0); // 429 在 SSE 之前，编排根本没启动
    } finally {
      for (const release of releases) release();
    }
  });

  it('用例11 提词兜底：fake chat 返回非法 JSON → 启发式兜底且 sync_events 有 kind=qa 的 extract 审计', async () => {
    fake.chatMode = 'bad';
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, 'picStore 在哪', cookieA);

    expect(frames.at(-1)?.event).toBe('done'); // 启发式兜底后流水线照常
    expect(fake.streamCalls).toBe(1);
    const audits = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id=$1 AND kind='qa' AND detail->>'step'='extract'`,
      [projectId],
    );
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0].detail.fallback).toBe(true);
  });

  it('用例12 越权：会话存在但不属于当前用户 → 404（不泄露存在性）', async () => {
    const projectId = await makeProject();
    const sid = await createSession(projectId, cookieA);
    const r = await ask(projectId, sid, 'picStore 在哪', cookieB);
    expect(r.status).toBe(404);
    expect(r.headers['content-type']).not.toContain('text/event-stream');
    expect(fake.streamCalls).toBe(0);
  });

  it('用例13 停用项目：出 notice{kind:project-disabled} 且先于 meta（覆盖正常出口）', async () => {
    testCfg.qa.contextBudget = 8192; // 防御：用例8 把预算改成 300 且未被复位
    const projectId = await makeProject();
    await disableProject(projectId);
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, 'picStore 在哪', cookieA);

    const noticeIdx = frames.findIndex((f) => f.event === 'notice' && f.data.kind === 'project-disabled');
    const metaIdx = frames.findIndex((f) => f.event === 'meta');
    expect(noticeIdx).toBeGreaterThanOrEqual(0);   // findIndex 未命中返回 -1，先钉非负，否则下一个比较可恒真
    expect(metaIdx).toBeGreaterThanOrEqual(0);
    expect(noticeIdx).toBeLessThan(metaIdx);
    expect(typeof frames[noticeIdx]?.data.disabledAt).toBe('string'); // R39 的前向兼容字段随帧发出
    expect(frames.at(-1)?.event).toBe('done');                        // 标注不拦截：问答照常走完
  });

  it('用例14 停用项目 + 检索零命中：仍发 notice（覆盖「未找到」早退出口）', async () => {
    testCfg.qa.contextBudget = 8192;
    fake.emptyRetrieval = true; // 触发三级「未找到」终态
    const projectId = await makeProject();
    await disableProject(projectId);
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, 'picStore 在哪', cookieA);

    expect(frames.some((f) => f.event === 'notice' && f.data.kind === 'project-disabled')).toBe(true);
    expect(frames.at(-1)?.event).toBe('done');
  });

  it('用例15 未停用项目：流里没有 project-disabled notice（负例，且流本身正常）', async () => {
    testCfg.qa.contextBudget = 8192;
    const projectId = await makeProject(); // 不设 disabled_at
    const sid = await createSession(projectId, cookieA);
    const frames = await askParsed(projectId, sid, 'picStore 在哪', cookieA);

    expect(frames.some((f) => f.event === 'meta')).toBe(true); // 防「流空 ⇒ 空过」
    expect(frames.at(-1)?.event).toBe('done');
    expect(frames.some((f) => f.event === 'notice' && f.data.kind === 'project-disabled')).toBe(false);
  });
});
