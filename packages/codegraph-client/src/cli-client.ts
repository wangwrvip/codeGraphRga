import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { killTree } from './kill-tree';
import type { CodegraphClient, CodegraphIndexOptions, CodegraphStatusResult } from './types';

const DEFAULT_TIMEOUT_MS = 30 * 60_000; // 索引是长任务，给足时间（FGV100 实测 <30 分钟）

export class CliCodegraphClient implements CodegraphClient {
  constructor(private readonly binary = 'codegraph') {}

  async init(dir: string): Promise<void> {
    await this.run(['init', dir], DEFAULT_TIMEOUT_MS);
  }

  async indexAll(dir: string, opts: CodegraphIndexOptions = {}): Promise<void> {
    await this.run(opts.force ? ['index', '-f', dir] : ['index', dir], DEFAULT_TIMEOUT_MS);
  }

  async status(dir: string): Promise<CodegraphStatusResult> {
    if (!existsSync(join(dir, '.codegraph'))) {
      return { ok: false, exists: false, raw: { reason: 'no .codegraph dir' } };
    }
    try {
      const stdout = await this.run(['status', '-j', dir], 60_000);
      let raw: unknown = stdout;
      try { raw = JSON.parse(stdout); } catch { /* CLI 未输出 JSON 时按原文处理 */ }
      return { ok: true, exists: true, raw };
    } catch {
      return { ok: false, exists: true, raw: { reason: 'codegraph status failed' } };
    }
  }

  private run(args: string[], timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      // detached：让 codegraph 成为独立进程组组长。`/usr/local/bin/codegraph` 是 JS shim，真身是
      // 它 fork 出的平台二进制；只杀 shim 会让真身被 init 收养、继续占 I/O。按负 pid 杀整组。
      const child = spawn(this.binary, args, {
        env: { ...process.env, LC_ALL: 'C.UTF-8' },
        detached: true,
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => { killTree(child); reject(new Error(`codegraph 超时：${args.join(' ')}`)); }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve(stdout);
        reject(new Error(`codegraph ${args[0]} 失败（exit=${code}）：${stderr.slice(0, 300)}`));
      });
    });
  }
}
