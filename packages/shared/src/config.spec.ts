import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlatformConfig } from './config';
import {
  AI_CONTEXT_DEFAULT_BUDGET,
  AI_DIFF_DEFAULT_BUDGET,
  AI_IMPACT_DEFAULT_BUDGET,
  AI_ENGINES,
  AI_STATES,
  CHANNEL_KINDS,
  COMMENT_SOURCES,
  FINDING_SEVERITIES,
  HOOK_WAKE_KEY_PREFIX,
  HOOK_WAKE_TTL_SEC,
  IMPACT_LEVELS,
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
  impactJobId,
  notifyJobId,
  reviewJobId,
  reviewTimeoutJobId,
  syncJobId,
  watchJobId,
  watchNowJobId,
  watchScanJobId,
} from './dto';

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

  it('环境变量覆盖：KB_WATCH_MAX_PROJECTS_PER_TICK / KB_WATCH_WAKE_TICK_SEC / KB_NOTIFY_MAX_REVS_PER_MESSAGE / KB_REVIEW_TIMEOUT_HOURS / KB_AI_*_BUDGET / KB_LLM_MAX_TOKENS 逐项生效', () => {
    process.env.KB_WATCH_MAX_PROJECTS_PER_TICK = '7';
    process.env.KB_WATCH_WAKE_TICK_SEC = '3';
    process.env.KB_NOTIFY_MAX_REVS_PER_MESSAGE = '5';
    process.env.KB_REVIEW_TIMEOUT_HOURS = '48';
    process.env.KB_AI_CONTEXT_BUDGET = '2048';
    process.env.KB_AI_DIFF_BUDGET = '1024';
    process.env.KB_AI_IMPACT_BUDGET = '512';
    process.env.KB_LLM_MAX_TOKENS = '512';
    const cfg = loadPlatformConfig(emptyCwd);
    expect(cfg.watch.maxProjectsPerTick).toBe(7);
    expect(cfg.watch.wakeTickSec).toBe(3);
    expect(cfg.notify.maxRevsPerMessage).toBe(5);
    expect(cfg.review.defaultTimeoutHours).toBe(48);
    expect(cfg.ai.contextBudget).toBe(2048);
    expect(cfg.ai.diffBudget).toBe(1024);
    expect(cfg.ai.impactBudget).toBe(512);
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
    expect([...AI_STATES]).toEqual(['pending', 'done', 'unavailable']);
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
});
