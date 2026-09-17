import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadEnvFile(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if (/^".*"$/.test(v) || /^'.*'$/.test(v)) v = v.slice(1, -1);       // 引号包裹：原样去引号
    else v = v.replace(/\s+#.*$/, '');                                   // 未引号：# 前有空白视为行内注释（dotenv 语义）
    process.env[m[1]] = v;
  }
}

/** 从 fromDir 向上最多 6 层找 .env（本地 dev：仓库根 .env；容器内用真实环境变量，找不到即跳过） */
export function loadRepoEnv(fromDir: string): void {
  let dir = resolve(fromDir);
  for (let i = 0; i < 6; i++) {
    const p = resolve(dir, '.env');
    if (existsSync(p)) { loadEnvFile(p); return; }
    dir = resolve(dir, '..');
  }
}
