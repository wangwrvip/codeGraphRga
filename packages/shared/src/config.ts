import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadRepoEnv } from './env-file';
import {
  AI_CONTEXT_DEFAULT_BUDGET,
  AI_DIFF_DEFAULT_BUDGET,
  LLM_DEFAULT_MAX_TOKENS,
  NOTIFY_MAX_REVS_PER_MESSAGE,
  REVIEW_DEFAULT_TIMEOUT_HOURS,
  WATCH_DEFAULT_INTERVAL_SEC,
  WATCH_MAX_PROJECTS_PER_TICK,
  WATCH_WAKE_TICK_SEC,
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
  ai: { contextBudget: number; diffBudget: number };
  llm: { baseUrl?: string; apiKey?: string; model?: string; maxTokens: number };
  claude: { proxy?: string; binary: string };
  /** 通知里绝对链接的前缀；未配置 → 通知使用相对链接 */
  webBaseUrl?: string;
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
      contextBudget: Number(process.env.KB_AI_CONTEXT_BUDGET ?? AI_CONTEXT_DEFAULT_BUDGET),
      diffBudget: Number(process.env.KB_AI_DIFF_BUDGET ?? AI_DIFF_DEFAULT_BUDGET),
    },
    llm: {
      baseUrl: process.env.KB_LLM_BASE_URL,
      apiKey: process.env.KB_LLM_API_KEY,
      model: process.env.KB_LLM_MODEL,
      maxTokens: Number(process.env.KB_LLM_MAX_TOKENS ?? LLM_DEFAULT_MAX_TOKENS),
    },
    claude: {
      proxy: process.env.KB_CLAUDE_HEADLESS_PROXY,
      binary: process.env.KB_CLAUDE_BINARY ?? 'claude',
    },
    webBaseUrl: process.env.KB_WEB_BASE_URL?.replace(/\/+$/, ''),
  };
}
