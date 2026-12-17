import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadRepoEnv } from './env-file';
import {
  AI_CONTEXT_DEFAULT_BUDGET,
  AI_DIFF_DEFAULT_BUDGET,
  AI_IMPACT_DEFAULT_BUDGET,
  AI_OUTPUT_DEFAULT_BUDGET_TOKENS,
  AI_REQUEST_DEFAULT_TIMEOUT_MS,
  AI_REVIEW_MAX_BATCHES_DEFAULT,
  INDEX_BUILD_TIMEOUT_DEFAULT_MS,
  INDEX_SYNC_TIMEOUT_DEFAULT_MS,
  LLM_DEFAULT_MAX_TOKENS,
  NOTIFY_MAX_REVS_PER_MESSAGE,
  REVIEW_DEFAULT_TIMEOUT_HOURS,
  WATCH_DEFAULT_INTERVAL_SEC,
  WATCH_MAX_PROJECTS_PER_TICK,
  WATCH_WAKE_TICK_SEC,
  MCP_DIFF_MAX_CHARS_DEFAULT,
  MCP_PORT_DEFAULT,
  MCP_RATE_LIMIT_PER_MIN_DEFAULT,
  QA_CACHE_TTL_DAYS_DEFAULT,
  QA_CONTEXT_DEFAULT_BUDGET,
  QA_MAX_CONCURRENT_DEFAULT,
} from './constants';

/** M-6：productsRoot 默认从仓库根推导（向上找 pnpm-workspace.yaml），避免 api/worker 各自 cwd 分叉 */
function defaultProductsRoot(cwd: string): string {
  let dir = resolve(cwd);
  for (let i = 0; i < 6; i++) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return resolve(dir, 'products');
    dir = resolve(dir, '..');
  }
  return resolve(cwd, 'products');
}

/** `KB_QA_TERM_DICT` 的一条词条：zh = 问题里可能出现的中文业务词，en = 对应的英文检索词（≥1 个） */
export interface QaTermDictEntry {
  zh: string;
  en: string[];
}

export interface PlatformConfig {
  pg: { host: string; port: number; user: string; password: string; database: string };
  redis: { host: string; port: number };
  masterKey: string | undefined;
  sessionSecret: string | undefined;
  adminUser: string | undefined;
  adminPassword: string | undefined;
  productsRoot: string;
  apiPort: number;
  // —— svn-commit-notify-review 追加：均带默认值，老部署不配也能跑 ——
  watch: { defaultIntervalSec: number; maxProjectsPerTick: number; wakeTickSec: number };
  notify: { maxRevsPerMessage: number };
  review: { defaultTimeoutHours: number };
  ai: { contextBudget: number; diffBudget: number; impactBudget: number; outputBudgetTokens: number; requestTimeoutMs: number; reviewMaxBatches: number };
  /** baseUrl 存 OpenAI 兼容的原始根，不带 /v1；/v1 由 LLM 适配层拼接 */
  llm: { baseUrl?: string; apiKey?: string; model?: string; maxTokens: number };
  claude: { proxy?: string; binary: string };
  /** 通知里绝对链接的前缀；未配置 → 通知使用相对链接 */
  webBaseUrl?: string;
  // —— TASK-053：每日凌晨 2 点 codegraph 增量索引同步 ——
  indexSync: { timeoutMs: number };
  // —— TASK-054：codegraph 全量构建（init / indexAll）超时，与增量 sync 分开配置 ——
  indexBuild: { timeoutMs: number };
  // —— ai-qa-and-mcp 追加：代码问答与 MCP 服务配置段，均带默认值 ——
  qa: { contextBudget: number; maxConcurrent: number; cacheTtlDays: number; termDict: QaTermDictEntry[] };
  mcp: { port: number; rateLimitPerMin: number; diffMaxChars: number };
}

/**
 * 空串归一：容器里 `${VAR:-}` 会把「未配置」渲染成空串而非不存在的键，
 * 于是 process.env.X === ''，与 `?: string` 声明的 undefined 语义不符。
 * 不归一的话 T13 拼 `${baseUrl}/v1` 会得到 `/v1`、T14 会把空串当有效代理传给子进程。
 * 这里在配置层收敛，避免摊给每个消费方。
 */
function emptyToUndefined(v: string | undefined): string | undefined {
  return v === '' ? undefined : v;
}

/**
 * 数值型 env 的兜底：**非数值（NaN/Infinity）与负数一律回退默认值**。
 *
 * 为什么必须有（T21 复查实测，真实 r4155 数据）：`KB_AI_IMPACT_BUDGET=abc` ⇒ `NaN` ⇒
 * `formatImpact` 里每个比较都是 false ⇒ **永不截断** ⇒ 提示词 313,486 字符 > `MAX_ARG_STRLEN`
 * 131,072 ⇒ `claude-headless` 的 `spawn E2BIG` **原样回归**。`flattenDiff`/`diffBudget` 同型
 * （同一类「非法配置静默关掉守卫」），故三个 AI 预算一起走本函数——**不是**某一段的特例。
 *
 * 空串同样回退默认（`Number('') === 0`，而「没配」渲染成空串是容器里的常见形态，见 `emptyToUndefined`）；
 * `0` 是**合法值**（明确表示不要这一段），只有负值按非法处理。
 * 其余数值 env（端口/间隔/超时）不走这里：那些值非法时应当在连接或调度处**响亮失败**，
 * 静默回退到默认端口反而更危险（已记账，不在本次范围）。
 */
function budgetFromEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * **严格正数**的数值 env 兜底：在 `budgetFromEnv` 口径上再排除 0——初审输出预算与请求超时
 * 没有「0 = 合法关闭」的语义（预算 0 = 初审必空转，超时 0 = 请求必超时），非正数一律回退
 * 默认（delta spec 场景「未配置时行为不变」：未设或非正整数 ⇒ 行为与引入前一致）。
 */
function positiveFromEnv(raw: string | undefined, fallback: number): number {
  const n = budgetFromEnv(raw, fallback);
  return n > 0 ? n : fallback;
}

/**
 * `KB_QA_TERM_DICT` 解析：`中文词=英文词1,英文词2;中文词2=英文词3`——分号分条目、
 * 等号分中英、逗号分多英文词。畸形条目（缺 `=`、中文侧空、英文侧全空）**跳过不报错**：
 * 词典是运维手写的检索增强项，一条写坏不应拖垮 QA 提词。未设/空串（容器 `${VAR:-}`
 * 渲染形态）→ `[]`（无词典），提词行为与原来完全一致。
 */
function parseTermDict(raw: string | undefined): QaTermDictEntry[] {
  const text = emptyToUndefined(raw);
  if (text === undefined) return [];
  const entries: QaTermDictEntry[] = [];
  for (const item of text.split(';')) {
    const eq = item.indexOf('=');
    if (eq < 0) continue; // 缺 =：畸形条目
    const zh = item.slice(0, eq).trim();
    const en = item
      .slice(eq + 1)
      .split(',')
      .map((w) => w.trim())
      .filter((w) => w.length > 0);
    if (zh.length === 0 || en.length === 0) continue; // 空边：中/英任一侧无有效词
    entries.push({ zh, en });
  }
  return entries;
}

export function loadPlatformConfig(cwd: string): PlatformConfig {
  loadRepoEnv(cwd);
  return {
    pg: {
      host: process.env.KB_PG_HOST ?? '127.0.0.1',
      port: Number(process.env.KB_PG_PORT ?? 5432),
      user: process.env.KB_PG_USER ?? 'kb',
      password: process.env.KB_PG_PASSWORD ?? 'kb_dev_password',
      database: process.env.KB_PG_DB ?? 'kb',
    },
    redis: {
      host: process.env.KB_REDIS_HOST ?? '127.0.0.1',
      port: Number(process.env.KB_REDIS_PORT ?? 6379),
    },
    masterKey: process.env.KB_MASTER_KEY,
    sessionSecret: process.env.KB_SESSION_SECRET,
    adminUser: process.env.KB_ADMIN_USER,
    adminPassword: process.env.KB_ADMIN_PASSWORD,
    productsRoot: process.env.KB_PRODUCTS_ROOT ?? defaultProductsRoot(cwd),
    apiPort: Number(process.env.KB_API_PORT ?? 3000),
    watch: {
      defaultIntervalSec: Number(process.env.KB_WATCH_INTERVAL_SEC ?? WATCH_DEFAULT_INTERVAL_SEC),
      maxProjectsPerTick: Number(process.env.KB_WATCH_MAX_PROJECTS_PER_TICK ?? WATCH_MAX_PROJECTS_PER_TICK),
      wakeTickSec: Number(process.env.KB_WATCH_WAKE_TICK_SEC ?? WATCH_WAKE_TICK_SEC),
    },
    notify: {
      maxRevsPerMessage: Number(process.env.KB_NOTIFY_MAX_REVS_PER_MESSAGE ?? NOTIFY_MAX_REVS_PER_MESSAGE),
    },
    review: {
      defaultTimeoutHours: Number(process.env.KB_REVIEW_TIMEOUT_HOURS ?? REVIEW_DEFAULT_TIMEOUT_HOURS),
    },
    ai: {
      contextBudget: budgetFromEnv(process.env.KB_AI_CONTEXT_BUDGET, AI_CONTEXT_DEFAULT_BUDGET),
      diffBudget: budgetFromEnv(process.env.KB_AI_DIFF_BUDGET, AI_DIFF_DEFAULT_BUDGET),
      impactBudget: budgetFromEnv(process.env.KB_AI_IMPACT_BUDGET, AI_IMPACT_DEFAULT_BUDGET),
      // 初审输出预算与请求超时（ai-output-budget-env）：非法值回退默认 = 行为与引入前一致；
      // 与三个段落预算不同，这两个键没有「0 = 关闭」语义，故走 positiveFromEnv
      outputBudgetTokens: positiveFromEnv(process.env.KB_AI_OUTPUT_BUDGET_TOKENS, AI_OUTPUT_DEFAULT_BUDGET_TOKENS),
      requestTimeoutMs: positiveFromEnv(process.env.KB_AI_REQUEST_TIMEOUT_MS, AI_REQUEST_DEFAULT_TIMEOUT_MS),
      // 分批评审批数上限（ai-review-batching）：与输出预算/超时同走 positiveFromEnv——
      // 上限没有「0 = 关闭」语义（0 批 = 什么都评不了），非正数一律回退默认
      reviewMaxBatches: positiveFromEnv(process.env.KB_AI_REVIEW_MAX_BATCHES, AI_REVIEW_MAX_BATCHES_DEFAULT),
    },
    llm: {
      // 存 OpenAI 兼容的原始根（如 https://opencode.ai/zen/go），不带 /v1——/v1 由 LLM 适配层拼接
      baseUrl: emptyToUndefined(process.env.KB_LLM_BASE_URL),
      apiKey: emptyToUndefined(process.env.KB_LLM_API_KEY),
      model: emptyToUndefined(process.env.KB_LLM_MODEL),
      maxTokens: Number(process.env.KB_LLM_MAX_TOKENS ?? LLM_DEFAULT_MAX_TOKENS),
    },
    claude: {
      proxy: emptyToUndefined(process.env.KB_CLAUDE_HEADLESS_PROXY),
      // binary 空串的语义是「没指定」而非「不要二进制」，因此落到默认值 claude
      binary: emptyToUndefined(process.env.KB_CLAUDE_BINARY) ?? 'claude',
    },
    webBaseUrl: emptyToUndefined(process.env.KB_WEB_BASE_URL?.replace(/\/+$/, '')),
    indexSync: {
      // 每日 codegraph sync 单次超时：非正/非法回退 4h（与 AI 超时同款 positiveFromEnv 口径）
      timeoutMs: positiveFromEnv(process.env.KB_INDEX_SYNC_TIMEOUT_MS, INDEX_SYNC_TIMEOUT_DEFAULT_MS),
    },
    indexBuild: {
      // codegraph 全量构建（init / indexAll）超时：非正/非法回退 4h；大仓库重建由该窗口兜底
      timeoutMs: positiveFromEnv(process.env.KB_INDEX_BUILD_TIMEOUT_MS, INDEX_BUILD_TIMEOUT_DEFAULT_MS),
    },
    // qa/mcp 六个数值项统一走 budgetFromEnv（非法/负值回退默认）：限流与截断守卫若是
    // 被非法配置静默关掉，比响亮失败更危险——与 AI 预算同一条教训，不各写一份口径。
    qa: {
      contextBudget: budgetFromEnv(process.env.KB_QA_CONTEXT_BUDGET, QA_CONTEXT_DEFAULT_BUDGET),
      maxConcurrent: budgetFromEnv(process.env.KB_QA_MAX_CONCURRENT, QA_MAX_CONCURRENT_DEFAULT),
      cacheTtlDays: budgetFromEnv(process.env.KB_QA_CACHE_TTL_DAYS, QA_CACHE_TTL_DAYS_DEFAULT),
      // 术语词典：字符串条目结构（分号/等号/逗号），不走 budgetFromEnv 的数值口径
      termDict: parseTermDict(process.env.KB_QA_TERM_DICT),
    },
    mcp: {
      port: budgetFromEnv(process.env.KB_MCP_PORT, MCP_PORT_DEFAULT),
      rateLimitPerMin: budgetFromEnv(process.env.KB_MCP_RATE_LIMIT_PER_MIN, MCP_RATE_LIMIT_PER_MIN_DEFAULT),
      diffMaxChars: budgetFromEnv(process.env.KB_MCP_DIFF_MAX_CHARS, MCP_DIFF_MAX_CHARS_DEFAULT),
    },
  };
}
