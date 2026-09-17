import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadRepoEnv } from './env-file';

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
  };
}
