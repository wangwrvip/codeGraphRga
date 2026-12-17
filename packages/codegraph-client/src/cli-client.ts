import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { killTree } from './kill-tree';
import type { CodegraphClient, CodegraphIndexOptions, CodegraphStatusResult } from './types';

const DEFAULT_TIMEOUT_MS = 30 * 60_000; // init/index 是长任务，给足时间（FGV100 实测 <30 分钟）
/** 增量 sync 的默认超时：每日凌晨批量跑，允许大仓库跑完（4 小时；由 worker 配置覆盖） */
export const DEFAULT_SYNC_TIMEOUT_MS = 4 * 60 * 60_000;
const SYNC_LOCK_RETRY_DELAY_MS = 2_000;

/** CliCodegraphClient 的可选参数（测试/不同调用方按需覆盖 sync 超时） */
export interface CliCodegraphClientOptions {
  /** 单次 codegraph sync 超时（ms）；非正数回退 DEFAULT_SYNC_TIMEOUT_MS */
  syncTimeoutMs?: number;
}

export class CliCodegraphClient implements CodegraphClient {
  private readonly syncTimeoutMs: number;

  constructor(
    private readonly binary = 'codegraph',
    options: CliCodegraphClientOptions = {},
  ) {
    const configured = options.syncTimeoutMs;
    this.syncTimeoutMs = typeof configured === 'number' && Number.isFinite(configured) && configured > 0
      ? configured
      : DEFAULT_SYNC_TIMEOUT_MS;
  }

  async init(dir: string): Promise<void> {
    await this.run(['init', dir], DEFAULT_TIMEOUT_MS);
  }

  async indexAll(dir: string, opts: CodegraphIndexOptions = {}): Promise<void> {
    await this.run(opts.force ? ['index', '-f', dir] : ['index', dir], DEFAULT_TIMEOUT_MS);
  }

  /**
   * 增量同步：只追「上次索引之后的文件变更」。实测无变更时 fgv100（3k 文件）1.06s、
   * fg100（216k 文件 / 16G）18.63s，不做全量重建。
   *
   * 与 init/index 不同，sync 要拿索引的**写者锁**：在线查询不受影响（WAL 读并发，实测 8 次
   * 查询全部成功），但另一个写者（并发的 sync/index）会让它直接失败。锁冲突是短暂的，
   * 退避后重试一次；其余失败（未初始化、参数错）重试无意义，原样上抛。
   */
  async sync(dir: string): Promise<void> {
    // 不再传 `-q`：codegraph 的 quiet 分支会把 sync 抛出的真实错误吞掉后直接 exit(1)，
    // worker 只能收到底层空 stderr（历史失败无法排查）；非 quiet 会把 `Failed to sync: ...`
    // 写到 stderr，既保留真实失败原因，也让下面的锁冲突重试能够命中消息。
    try {
      await this.run(['sync', dir], this.syncTimeoutMs);
    } catch (err) {
      if (!/database is locked|file lock/i.test(String((err as Error).message))) throw err;
      await new Promise((r) => setTimeout(r, SYNC_LOCK_RETRY_DELAY_MS));
      await this.run(['sync', dir], this.syncTimeoutMs);
    }
  }

  /**
   * 健康探测：`status -j` 会**扫描整个工作副本**算 pendingChanges（fgv100 3k 文件 6s，
   * fg100 216k 文件远超下面 60s 的超时）。因此**不要把它放进常规轮询**——超时会被调用方
   * 误判为「索引不健康」而触发全量重建；只用于状态未知时的接管判断（见 stepIndex）。
   */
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
      // CODEGRAPH_NO_WATCHDOG：关掉 codegraph 自带的存活性看门狗。它是给常驻 daemon 用的
      // （daemon 主线程只做快速有界工作，60s 无心跳即判死锁）；而 CLI `index`/`init` 路径把
      // SQLite 放在同一线程上跑，一段长同步语句就会让事件循环静默超过它的**硬上限**
      // （10 × 60s 连续无心跳），把仍在推进的**健康**索引 SIGKILL 掉——fg100 实测：216k 文件
      // 的厂商树每轮跑到 26–28 分钟被杀，而 codegraph.db 一直增长到 1.78 GiB。本客户端每次
      // 调用都有自己的超时 SIGKILL 兜底，看门狗在此纯属多余，故显式关闭。
      // detached：让 codegraph 成为独立进程组组长，超时时才能按负 pid 杀掉它 fork 出的
      // 平台二进制（child.kill 只杀得到 npm shim，真身会被 init 收养继续吃 I/O）。
      const child = spawn(this.binary, args, {
        env: { ...process.env, LC_ALL: 'C.UTF-8', CODEGRAPH_NO_WATCHDOG: '1' },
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
