import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlatformConfig } from './config';
import {
  AI_CONTEXT_DEFAULT_BUDGET,
  AI_DIFF_DEFAULT_BUDGET,
  AI_IMPACT_DEFAULT_BUDGET,
  AI_OUTPUT_DEFAULT_BUDGET_TOKENS,
  AI_REQUEST_DEFAULT_TIMEOUT_MS,
  AI_ENGINES,
  AI_STATES,
  CHANNEL_KINDS,
  COMMENT_SOURCES,
  FINDING_SEVERITIES,
  HOOK_WAKE_KEY_PREFIX,
  HOOK_WAKE_TTL_SEC,
  IMPACT_LEVELS,
  INDEX_BUILD_TIMEOUT_DEFAULT_MS,
  INDEX_SYNC_TIMEOUT_DEFAULT_MS,
  LLM_BUDGET_MULTIPLIER,
  LLM_DEFAULT_MAX_TOKENS,
  LLM_REQUEST_TIMEOUT_MS,
  NOTIFY_CHANNEL_RETRY,
  NOTIFY_LEVELS,
  NOTIFY_MAX_REVS_PER_MESSAGE,
  NOTIFY_RETRY_BACKOFF_MS,
  QUEUE_AI_REVIEW,
  QUEUE_IMPACT,
  QUEUE_NOTIFY,
  QUEUE_REVIEW,
  QUEUE_REVIEW_TIMEOUT,
  QUEUE_WATCH,
  REVIEW_DEFAULT_TIMEOUT_HOURS,
  REVIEW_JOB_ATTEMPTS,
  REVIEW_STATUS,
  WATCH_DEFAULT_INTERVAL_SEC,
  WATCH_MAX_PROJECTS_PER_TICK,
  WATCH_MIN_INTERVAL_SEC,
  WATCH_WAKE_TICK_SEC,
} from './constants';
import {
  aiReviewJobId,
  commitDiffJobId,
  impactJobId,
  notifyJobId,
  reviewJobId,
  reviewTimeoutJobId,
  syncJobId,
  watchJobId,
  watchNowJobId,
  watchScanJobId,
} from './dto';
// 仅类型导入（swc 会整体擦除）：qa-events 尚未创建时也不影响本文件既有用例，
// 「模块存在性」由新增用例内的动态 import 在运行期钉住。
import type { QaSseEvent } from './qa-events';

// loadPlatformConfig 会调 loadRepoEnv(cwd) 向上找 .env：指到 tmpdir 下的空目录，
// 避免读到仓库根 .env 导致默认值断言随本地环境漂移。
const emptyCwd = mkdtempSync(join(tmpdir(), 'kb-config-'));

// 备份/恢复整个 process.env：用例会改写 KB_*，不能污染同进程内的其他 spec。
const savedEnv: Record<string, string | undefined> = { ...process.env };

beforeEach(() => {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('KB_')) delete process.env[k];
  }
});

afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v !== undefined) process.env[k] = v;
  }
});

afterAll(() => {
  rmSync(emptyCwd, { recursive: true, force: true });
});

describe('loadPlatformConfig：watch/notify/review/ai/llm/claude/webBaseUrl 追加字段', () => {
  it('默认值：未设任何 KB_* 时 watch 间隔 60s、单轮上限 50、唤醒 tick 10s、聚合上限 20、评审超时 24h、AI 预算 8192/4096/4096（上下文/diff/影响面）、LLM maxTokens 1024', () => {
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.watch.defaultIntervalSec).toBe(60);
    expect(cfg.watch.maxProjectsPerTick).toBe(50);
    expect(cfg.watch.wakeTickSec).toBe(10);
    expect(cfg.notify.maxRevsPerMessage).toBe(20);
    expect(cfg.review.defaultTimeoutHours).toBe(24);
    expect(cfg.ai.contextBudget).toBe(8192);
    expect(cfg.ai.diffBudget).toBe(4096);
    expect(cfg.ai.impactBudget).toBe(8192);
    expect(cfg.llm.maxTokens).toBe(1024);
  });

  it('环境变量覆盖：KB_WATCH_INTERVAL_SEC=5 时读到 5（不在此处钳位，钳位在调度器 T3）', () => {
    process.env.KB_WATCH_INTERVAL_SEC = '5';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.watch.defaultIntervalSec).toBe(5);
  });

  it('环境变量覆盖：KB_WATCH_MAX_PROJECTS_PER_TICK / KB_WATCH_WAKE_TICK_SEC / KB_NOTIFY_MAX_REVS_PER_MESSAGE / KB_REVIEW_TIMEOUT_HOURS / KB_AI_*_BUDGET / KB_AI_REVIEW_MAX_BATCHES / KB_LLM_MAX_TOKENS 逐项生效', () => {
    process.env.KB_WATCH_MAX_PROJECTS_PER_TICK = '7';
    process.env.KB_WATCH_WAKE_TICK_SEC = '3';
    process.env.KB_NOTIFY_MAX_REVS_PER_MESSAGE = '5';
    process.env.KB_REVIEW_TIMEOUT_HOURS = '48';
    process.env.KB_AI_CONTEXT_BUDGET = '2048';
    process.env.KB_AI_DIFF_BUDGET = '1024';
    process.env.KB_AI_IMPACT_BUDGET = '512';
    process.env.KB_AI_REVIEW_MAX_BATCHES = '2';
    process.env.KB_LLM_MAX_TOKENS = '512';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.watch.maxProjectsPerTick).toBe(7);
    expect(cfg.watch.wakeTickSec).toBe(3);
    expect(cfg.notify.maxRevsPerMessage).toBe(5);
    expect(cfg.review.defaultTimeoutHours).toBe(48);
    expect(cfg.ai.contextBudget).toBe(2048);
    expect(cfg.ai.diffBudget).toBe(1024);
    expect(cfg.ai.impactBudget).toBe(512);
    expect(cfg.ai.reviewMaxBatches).toBe(2);
    expect(cfg.llm.maxTokens).toBe(512);
  });

  it('预算 env 非数值 → 回退默认：NaN 会让 formatImpact/flattenDiff 的预算比较恒为 false ⇒ 截断守卫整体失效（E2BIG 回归）', () => {
    process.env.KB_AI_CONTEXT_BUDGET = 'abc';
    process.env.KB_AI_DIFF_BUDGET = '4k';
    process.env.KB_AI_IMPACT_BUDGET = '  ';

    const cfg = loadPlatformConfig(emptyCwd);

    // 不能是 NaN，也不能是 0（空串被 Number() 读成 0，同样会让整段消失）
    expect(cfg.ai.contextBudget).toBe(AI_CONTEXT_DEFAULT_BUDGET);
    expect(cfg.ai.diffBudget).toBe(AI_DIFF_DEFAULT_BUDGET);
    expect(cfg.ai.impactBudget).toBe(AI_IMPACT_DEFAULT_BUDGET);
  });

  it('预算 env 为负数 → 同样回退默认（负预算不是「更省」，是让守卫失效）；0 是合法值（明确表示不要这一段）', () => {
    process.env.KB_AI_IMPACT_BUDGET = '-1';
    expect(loadPlatformConfig(emptyCwd).ai.impactBudget).toBe(AI_IMPACT_DEFAULT_BUDGET);

    process.env.KB_AI_IMPACT_BUDGET = '0';
    expect(loadPlatformConfig(emptyCwd).ai.impactBudget).toBe(0);
  });

  it('ai-output-budget-env：KB_AI_OUTPUT_BUDGET_TOKENS / KB_AI_REQUEST_TIMEOUT_MS 读取生效，未设与非正数回退默认', () => {
    // 未设 → 默认 = 行为与引入前一致（2000 → 适配层 ×4 放大下发 8000；超时 300s）
    const base = loadPlatformConfig(emptyCwd);
    expect(base.ai.outputBudgetTokens).toBe(AI_OUTPUT_DEFAULT_BUDGET_TOKENS);
    expect(base.ai.requestTimeoutMs).toBe(AI_REQUEST_DEFAULT_TIMEOUT_MS);

    // 配了 → 逐项读取（预算 3000 → 下发 max_tokens=12000；超时 600s）
    process.env.KB_AI_OUTPUT_BUDGET_TOKENS = '3000';
    process.env.KB_AI_REQUEST_TIMEOUT_MS = '600000';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.ai.outputBudgetTokens).toBe(3000);
    expect(cfg.ai.requestTimeoutMs).toBe(600000);

    // 非法（abc）与 0 → 回退默认：这两个键没有「0 = 关闭」语义（预算 0 = 初审必空转、
    // 超时 0 = 请求必超时），非正数一律回退（delta spec 场景「未配置时行为不变」）
    process.env.KB_AI_OUTPUT_BUDGET_TOKENS = 'abc';
    process.env.KB_AI_REQUEST_TIMEOUT_MS = '0';
    const bad = loadPlatformConfig(emptyCwd);
    expect(bad.ai.outputBudgetTokens).toBe(AI_OUTPUT_DEFAULT_BUDGET_TOKENS);
    expect(bad.ai.requestTimeoutMs).toBe(AI_REQUEST_DEFAULT_TIMEOUT_MS);

    process.env.KB_AI_OUTPUT_BUDGET_TOKENS = '-1';
    expect(loadPlatformConfig(emptyCwd).ai.outputBudgetTokens).toBe(AI_OUTPUT_DEFAULT_BUDGET_TOKENS);
  });

  it('KB_AI_REVIEW_MAX_BATCHES：未设 → 默认 4；合法正数生效；0/负/非法回退 4（positiveFromEnv 口径）', () => {
    expect(loadPlatformConfig(emptyCwd).ai.reviewMaxBatches).toBe(4);

    process.env.KB_AI_REVIEW_MAX_BATCHES = '8';
    expect(loadPlatformConfig(emptyCwd).ai.reviewMaxBatches).toBe(8);

    for (const bad of ['0', '-1', 'abc', '  ']) {
      process.env.KB_AI_REVIEW_MAX_BATCHES = bad;
      expect(loadPlatformConfig(emptyCwd).ai.reviewMaxBatches).toBe(4);
    }
  });

  it('TASK-053：KB_INDEX_SYNC_TIMEOUT_MS 默认 4h；合法正数覆盖；0/负/非法回退默认', () => {
    expect(loadPlatformConfig(emptyCwd).indexSync.timeoutMs).toBe(INDEX_SYNC_TIMEOUT_DEFAULT_MS);
    expect(INDEX_SYNC_TIMEOUT_DEFAULT_MS).toBe(4 * 60 * 60 * 1000);

    process.env.KB_INDEX_SYNC_TIMEOUT_MS = '7200000';
    expect(loadPlatformConfig(emptyCwd).indexSync.timeoutMs).toBe(7_200_000);

    for (const bad of ['0', '-1', 'abc', '  ']) {
      process.env.KB_INDEX_SYNC_TIMEOUT_MS = bad;
      expect(loadPlatformConfig(emptyCwd).indexSync.timeoutMs).toBe(INDEX_SYNC_TIMEOUT_DEFAULT_MS);
    }
  });

  it('TASK-054：KB_INDEX_BUILD_TIMEOUT_MS 默认 4h；合法正数覆盖；0/负/非法回退默认', () => {
    expect(loadPlatformConfig(emptyCwd).indexBuild.timeoutMs).toBe(INDEX_BUILD_TIMEOUT_DEFAULT_MS);
    expect(INDEX_BUILD_TIMEOUT_DEFAULT_MS).toBe(4 * 60 * 60 * 1000);

    process.env.KB_INDEX_BUILD_TIMEOUT_MS = '7200000';
    expect(loadPlatformConfig(emptyCwd).indexBuild.timeoutMs).toBe(7_200_000);

    for (const bad of ['0', '-1', 'abc', '  ']) {
      process.env.KB_INDEX_BUILD_TIMEOUT_MS = bad;
      expect(loadPlatformConfig(emptyCwd).indexBuild.timeoutMs).toBe(INDEX_BUILD_TIMEOUT_DEFAULT_MS);
    }
  });

  it('claude：KB_CLAUDE_BINARY 默认 claude，KB_CLAUDE_HEADLESS_PROXY 未配时 proxy 为 undefined', () => {
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.claude.binary).toBe('claude');
    expect(cfg.claude.proxy).toBeUndefined();
  });

  it('claude：KB_CLAUDE_BINARY / KB_CLAUDE_HEADLESS_PROXY 配了则读入', () => {
    process.env.KB_CLAUDE_BINARY = '/usr/local/bin/claude';
    process.env.KB_CLAUDE_HEADLESS_PROXY = 'http://192.168.50.32:7890';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.claude.binary).toBe('/usr/local/bin/claude');
    expect(cfg.claude.proxy).toBe('http://192.168.50.32:7890');
  });

  it('LLM 三元组：KB_LLM_BASE_URL/API_KEY/MODEL 读入 llm.*；未配时为 undefined', () => {
    const unset = loadPlatformConfig(emptyCwd);
    expect(unset.llm.baseUrl).toBeUndefined();
    expect(unset.llm.apiKey).toBeUndefined();
    expect(unset.llm.model).toBeUndefined();

    // 夹具刻意不带 /v1：该字段存的是 OpenAI 兼容的原始根，/v1 由 LLM 适配层拼接（见 config.ts 注释）
    process.env.KB_LLM_BASE_URL = 'http://192.168.50.32:8000';
    process.env.KB_LLM_API_KEY = 'sk-test';
    process.env.KB_LLM_MODEL = 'qwen2.5-7b';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.llm.baseUrl).toBe('http://192.168.50.32:8000');
    expect(cfg.llm.apiKey).toBe('sk-test');
    expect(cfg.llm.model).toBe('qwen2.5-7b');
  });

  it('KB_WEB_BASE_URL 未配时 webBaseUrl 为 undefined；配了则去掉尾部斜杠', () => {
    expect(loadPlatformConfig(emptyCwd).webBaseUrl).toBeUndefined();

    process.env.KB_WEB_BASE_URL = 'http://127.0.0.1:5173///';
    expect(loadPlatformConfig(emptyCwd).webBaseUrl).toBe('http://127.0.0.1:5173');

    process.env.KB_WEB_BASE_URL = 'http://127.0.0.1:5173';
    expect(loadPlatformConfig(emptyCwd).webBaseUrl).toBe('http://127.0.0.1:5173');
  });

  it('空串归一：容器下 ${VAR:-} 渲染出的空串等价于未配置，可选字符串字段归一为 undefined', () => {
    process.env.KB_LLM_BASE_URL = '';
    process.env.KB_LLM_API_KEY = '';
    process.env.KB_LLM_MODEL = '';
    process.env.KB_CLAUDE_HEADLESS_PROXY = '';
    process.env.KB_WEB_BASE_URL = '';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.llm.baseUrl).toBeUndefined();
    expect(cfg.llm.apiKey).toBeUndefined();
    expect(cfg.llm.model).toBeUndefined();
    expect(cfg.claude.proxy).toBeUndefined();
    expect(cfg.webBaseUrl).toBeUndefined();
  });

  it('空串归一例外：KB_CLAUDE_BINARY 空串不是「无」而是「用默认二进制」，落回 claude', () => {
    process.env.KB_CLAUDE_BINARY = '';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.claude.binary).toBe('claude');
  });

  it('空串归一不影响非空值：带尾斜杠的 KB_WEB_BASE_URL 仍按原语义去斜杠', () => {
    process.env.KB_WEB_BASE_URL = 'http://127.0.0.1:5173///';
    expect(loadPlatformConfig(emptyCwd).webBaseUrl).toBe('http://127.0.0.1:5173');
  });

  it('既有字段不受影响：pg/redis/productsRoot/apiPort 仍按原语义读取', () => {
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.pg.database).toBe('kb');
    expect(cfg.redis.port).toBe(6379);
    expect(cfg.apiPort).toBe(3000);
    expect(cfg.productsRoot).toBe(join(emptyCwd, 'products'));
  });
});

describe('constants：队列名、阈值与枚举元组', () => {
  it('队列名与简报逐字一致', () => {
    expect(QUEUE_WATCH).toBe('svn-watch');
    expect(QUEUE_IMPACT).toBe('commit-impact');
    expect(QUEUE_NOTIFY).toBe('commit-notify');
    expect(QUEUE_REVIEW).toBe('commit-review');
    expect(QUEUE_AI_REVIEW).toBe('ai-review');
    expect(QUEUE_REVIEW_TIMEOUT).toBe('review-timeout');
  });

  it('watch/notify/review/ai/llm 常量与简报逐字一致', () => {
    expect(WATCH_DEFAULT_INTERVAL_SEC).toBe(60);
    expect(WATCH_MIN_INTERVAL_SEC).toBe(10);
    expect(WATCH_MAX_PROJECTS_PER_TICK).toBe(50);
    expect(WATCH_WAKE_TICK_SEC).toBe(10);
    expect(HOOK_WAKE_KEY_PREFIX).toBe('kb:hook:wake:');
    expect(HOOK_WAKE_TTL_SEC).toBe(3600);
    expect(NOTIFY_MAX_REVS_PER_MESSAGE).toBe(20);
    expect(NOTIFY_CHANNEL_RETRY).toBe(3);
    expect(NOTIFY_RETRY_BACKOFF_MS).toBe(500);
    expect(REVIEW_DEFAULT_TIMEOUT_HOURS).toBe(24);
    expect(REVIEW_JOB_ATTEMPTS).toBe(3);
    expect(AI_CONTEXT_DEFAULT_BUDGET).toBe(8192);
    expect(AI_DIFF_DEFAULT_BUDGET).toBe(4096);
    expect(AI_IMPACT_DEFAULT_BUDGET).toBe(8192);
    expect(LLM_DEFAULT_MAX_TOKENS).toBe(1024);
    expect(LLM_BUDGET_MULTIPLIER).toBe(4);
    expect(LLM_REQUEST_TIMEOUT_MS).toBe(120_000);
  });

  it('枚举元组与简报逐字一致', () => {
    expect([...IMPACT_LEVELS]).toEqual(['symbol', 'file', 'unavailable']);
    expect([...REVIEW_STATUS]).toEqual(['pending', 'reviewing', 'approved', 'rejected']);
    expect([...AI_STATES]).toEqual(['pending', 'done', 'partial', 'unavailable']);
    expect([...COMMENT_SOURCES]).toEqual(['human', 'ai']);
    expect([...CHANNEL_KINDS]).toEqual(['wecom', 'dingtalk', 'email']);
    expect([...NOTIFY_LEVELS]).toEqual(['info', 'alert']);
    expect([...AI_ENGINES]).toEqual(['llm-rag', 'claude-headless']);
    expect([...FINDING_SEVERITIES]).toEqual(['info', 'warn', 'error']);
  });
});

describe('dto：jobId 契约', () => {
  it('jobId 契约：watch/impact/notify/review/ai-review/review-timeout/scan 的前缀与拼接', () => {
    expect(watchJobId(7)).toBe('watch:7');
    expect(watchNowJobId(7)).toBe('watch-now:7');
    expect(watchScanJobId()).toBe('watch-scan');
    expect(impactJobId(7, 'b1')).toBe('impact:7:b1');
    expect(notifyJobId(7, 'b1')).toBe('notify:7:b1');
    expect(reviewJobId(7, 'b1')).toBe('review:7:b1');
    expect(aiReviewJobId(9)).toBe('ai-review:9');
    // review-timeout 是**唯一**带阶段的 jobId：remind 与 escalate 各一个延迟任务，
    // 两个都必须能定点移除，故各自有独立的 3 段 jobId（见 dto.ts 的契约注释）。
    expect(reviewTimeoutJobId(9, 'remind')).toBe('review-timeout:9:remind');
    expect(reviewTimeoutJobId(9, 'escalate')).toBe('review-timeout:9:escalate');
  });

  it('jobId 契约：同一 projectId 下 watch 与 watch-now、同批不同 batchId 互不冲突；既有 syncJobId 语义不变', () => {
    expect(watchJobId(7)).not.toBe(watchNowJobId(7));
    expect(impactJobId(7, 'b1')).not.toBe(impactJobId(7, 'b2'));
    expect(syncJobId(7)).toBe('project:7:sync');
  });

  it('commitDiffJobId 契约：恰好 3 段冒号（bullmq 自定义 id 限制），rev 与 range、不同区间互不冲突', () => {
    expect(commitDiffJobId(3, 'rev', 9, 10)).toBe('cdiff:3:rev9-10');
    expect(commitDiffJobId(3, 'rev', 9, 10).split(':')).toHaveLength(3);
    expect(commitDiffJobId(3, 'rev', 9, 10)).not.toBe(commitDiffJobId(3, 'range', 9, 10));
    expect(commitDiffJobId(3, 'rev', 9, 10)).not.toBe(commitDiffJobId(3, 'rev', 9, 11));
  });

  it('commitDiffJobId 子路径维度：path 以 @ 后缀进第三段、仍是 3 段、不同 path 互不冲突、冒号转义', () => {
    expect(commitDiffJobId(3, 'rev', 3957, 3958, 'app_config')).toBe('cdiff:3:rev3957-3958@app_config');
    expect(commitDiffJobId(3, 'rev', 3957, 3958, 'app_config').split(':')).toHaveLength(3);
    expect(commitDiffJobId(3, 'rev', 3957, 3958, 'app_config')).not.toBe(commitDiffJobId(3, 'rev', 3957, 3958));
    expect(commitDiffJobId(3, 'rev', 3957, 3958, 'a/x.c')).not.toBe(commitDiffJobId(3, 'rev', 3957, 3958, 'b/x.c'));
    // 冒号转义 %3A：防御性保 3 段约束（svn 路径正常不含冒号）
    expect(commitDiffJobId(3, 'rev', 9, 10, 'a:b')).toBe('cdiff:3:rev9-10@a%3Ab');
    expect(commitDiffJobId(3, 'rev', 9, 10, 'a:b').split(':')).toHaveLength(3);
  });
});

// —— ai-qa-and-mcp 追加用例：qa/mcp 配置段、常量与 SSE 事件契约 ——
// 本组对新增常量/新模块一律用动态 import：RED 阶段它们尚不存在，顶层值 import 会让
// 整个 spec 文件在模块加载期集体失败；动态 import 把失败收敛到新用例自身。

describe('loadPlatformConfig：qa/mcp 追加段（ai-qa-and-mcp）', () => {
  it('默认值：未设任何 KB_* 时 qa = 8192/4/30（上下文字符预算/并发/缓存天数），mcp = 3100/30/20000（端口/每分钟限流/diff 截断）', () => {
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.qa.contextBudget).toBe(8192);
    expect(cfg.qa.maxConcurrent).toBe(4);
    expect(cfg.qa.cacheTtlDays).toBe(30);
    expect(cfg.mcp.port).toBe(3100);
    expect(cfg.mcp.rateLimitPerMin).toBe(30);
    expect(cfg.mcp.diffMaxChars).toBe(20000);
  });

  it('环境变量覆盖：KB_QA_CONTEXT_BUDGET=4096 / KB_MCP_PORT=3110 / KB_MCP_RATE_LIMIT_PER_MIN=60 逐项生效', () => {
    // KB_MCP_PORT 夹具取 3110：本地 dev 的 KB_API_PORT 已占 3100，业务上一律以 3110 覆盖（前置事实 12）
    process.env.KB_QA_CONTEXT_BUDGET = '4096';
    process.env.KB_MCP_PORT = '3110';
    process.env.KB_MCP_RATE_LIMIT_PER_MIN = '60';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.qa.contextBudget).toBe(4096);
    expect(cfg.mcp.port).toBe(3110);
    expect(cfg.mcp.rateLimitPerMin).toBe(60);
  });

  it('数值 env 非法/负值回退默认（budgetFromEnv 口径）：KB_QA_MAX_CONCURRENT=abc → 4，KB_MCP_DIFF_MAX_CHARS=-1 → 20000', () => {
    // 与 AI 预算同一条教训：非法配置静默变成 NaN/负数会让限流与截断守卫整体失效，六个数值项统一走 budgetFromEnv
    process.env.KB_QA_MAX_CONCURRENT = 'abc';
    process.env.KB_MCP_DIFF_MAX_CHARS = '-1';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.qa.maxConcurrent).toBe(4);
    expect(cfg.mcp.diffMaxChars).toBe(20000);
  });

  it('qa-events：SSE 事件契约模块存在，meta 事件对象可构造且字段与契约一致', async () => {
    // 静态 import type 会被 swc 擦除、测不出「模块还没建」；动态 import 让缺失在本用例内响亮失败。
    // 注意：本工具链 spec 不经任何 tsc（shared 构建排除 spec、vitest swc 只转译不查型），
    // 下面的类型标注不构成编译期校验、仅作文档性用法示例；字段/变体契约由源码断言用例钉住。
    await import('./qa-events');
    const meta: QaSseEvent = {
      event: 'meta',
      data: { sessionId: 11, userMessageId: 12, assistantMessageId: 13, cached: false, maxRev: null },
    };
    expect(meta.event).toBe('meta');
    expect(meta.data).toEqual({ sessionId: 11, userMessageId: 12, assistantMessageId: 13, cached: false, maxRev: null });
  });

  it('qa-events 源码断言：四个类型导出与七个事件变体名被钉住（spec 不经 tsc，契约只能钉源文本）', async () => {
    // 类型改名/删减不会让任何运行期用例失败（swc 不查型），按仓规源码断言手法钉住契约面：
    // 四个类型导出 + QaSseEvent 判别字段的七个变体字面量。
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(fileURLToPath(new URL('./qa-events.ts', import.meta.url)), 'utf8');
    for (const decl of [
      'export interface QaCitation',
      'export type QaNoticeKind',
      'export interface QaDegradedHit',
      'export type QaSseEvent',
    ]) {
      expect(src, `缺少契约导出：${decl}`).toContain(decl);
    }
    for (const variant of [
      "event: 'meta'",
      "event: 'delta'",
      "event: 'citation'",
      "event: 'notice'",
      "event: 'degraded'",
      "event: 'done'",
      "event: 'error'",
    ]) {
      expect(src, `缺少事件变体：${variant}`).toContain(variant);
    }
  });

  it('index.ts 桶文件 re-export qa-events（源码断言钉接线：type-only 模块无运行期导出可断言）', async () => {
    // qa-events 全部是类型：export * 不会产生任何运行期绑定，运行期无法证明 re-export 发生，
    // 故按仓规用源码断言钉住接线行——web 端从 @kb/shared 消费 QaSseEvent 依赖这一行。
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const barrel = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
    expect(barrel).toContain("export * from './qa-events';");
  });
});

describe('loadPlatformConfig：KB_QA_TERM_DICT 术语词典（QA 检索质量改进）', () => {
  it('未设 / 空串 / 纯分隔符 → []（无词典，提词行为与原来完全一致）', () => {
    expect(loadPlatformConfig(emptyCwd).qa.termDict).toEqual([]);

    process.env.KB_QA_TERM_DICT = ''; // 容器 ${VAR:-} 渲染出的空串 = 未配置
    expect(loadPlatformConfig(emptyCwd).qa.termDict).toEqual([]);

    process.env.KB_QA_TERM_DICT = ';;;';
    expect(loadPlatformConfig(emptyCwd).qa.termDict).toEqual([]);
  });

  it('合法词典全量解析：分号分条目、等号分中英、逗号分多英文词；两侧空白被 trim', () => {
    process.env.KB_QA_TERM_DICT = '录像=record,store;抓图=pic,capture;通道=channel';
    expect(loadPlatformConfig(emptyCwd).qa.termDict).toEqual([
      { zh: '录像', en: ['record', 'store'] },
      { zh: '抓图', en: ['pic', 'capture'] },
      { zh: '通道', en: ['channel'] },
    ]);

    process.env.KB_QA_TERM_DICT = ' 录像 = record , store ';
    expect(loadPlatformConfig(emptyCwd).qa.termDict).toEqual([{ zh: '录像', en: ['record', 'store'] }]);
  });

  it('畸形条目跳过不报错：缺 =、中文侧空、英文侧全空、英文段含空段（词典是增强项，一条写坏不拖垮提词）', () => {
    process.env.KB_QA_TERM_DICT = '录像record;=store;;抓图=pic,,capture;存储=,';
    expect(loadPlatformConfig(emptyCwd).qa.termDict).toEqual([{ zh: '抓图', en: ['pic', 'capture'] }]);
  });
});

describe('constants：QA/MCP 词汇表（ai-qa-and-mcp，与简报逐字一致）', () => {
  it('QA/MCP 常量逐字一致：上下文/并发/缓存、提词与检索上限、历史与会话、MCP 端口/限流/截断、PAT 语义', async () => {
    // 动态 import：RED 阶段这些导出尚不存在，命名空间访问得到 undefined，得到干净的断言失败
    const c = await import('./constants');
    // QA：上下文预算 8192（单位=字符，与 budget.ts 同口径）、并发 4、缓存 30 天
    expect(c.QA_CONTEXT_DEFAULT_BUDGET).toBe(8192);
    expect(c.QA_MAX_CONCURRENT_DEFAULT).toBe(4);
    expect(c.QA_CACHE_TTL_DAYS_DEFAULT).toBe(30);
    // QA 提词与检索纪律：提词输出预算 512（reasoning 类模型思考链耗预算，128 实测 content 为空）、词条 ≤8、top 符号 8、源码片段符号 ≤5、callers 取 3 符号且每符号 ≤10 条、README ≤1000 字符
    expect(c.QA_EXTRACT_MAX_TOKENS).toBe(512);
    expect(c.QA_EXTRACT_MAX_TERMS).toBe(8);
    expect(c.QA_TOP_SYMBOLS).toBe(8);
    expect(c.QA_MAX_SOURCE_SYMBOLS).toBe(5);
    expect(c.QA_CALLER_SYMBOLS).toBe(3);
    expect(c.QA_CALLERS_LIMIT).toBe(10);
    expect(c.QA_README_MAX_CHARS).toBe(1000);
    // QA 历史与会话：历史 ≤6 轮且 ≤2048 字符、标题 ≤120
    expect(c.QA_HISTORY_MAX_TURNS).toBe(6);
    expect(c.QA_HISTORY_MAX_CHARS).toBe(2048);
    expect(c.QA_SESSION_TITLE_MAX).toBe(120);
    // MCP：端口 3100、限流 30/min 突发 10、diff 截断 20000、PAT 前缀 kbp_ / 库存取明文前 8 位 / last_used 节流 60s
    expect(c.MCP_PORT_DEFAULT).toBe(3100);
    expect(c.MCP_RATE_LIMIT_PER_MIN_DEFAULT).toBe(30);
    expect(c.MCP_RATE_BURST).toBe(10);
    expect(c.MCP_DIFF_MAX_CHARS_DEFAULT).toBe(20000);
    expect(c.MCP_PAT_PREFIX).toBe('kbp_');
    expect(c.MCP_PAT_PREFIX_LEN).toBe(8);
    expect(c.MCP_PAT_LAST_USED_THROTTLE_SEC).toBe(60);
  });
});
