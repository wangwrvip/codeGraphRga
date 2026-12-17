import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DataSource } from 'typeorm';
import { SVN_PROJECT_LOCK_KEY, logInfo, logWarn, projectWorkdir } from '@kb/shared';
import type { CodegraphClient } from '@kb/codegraph-client';
import { writeAudit } from './audit';

/** 探针依赖：单测可注入进程存活/命令行读取，生产走 /proc（worker 容器内与 codegraph 同 PID 命名空间） */
export interface IndexSyncProbeDeps {
  isProcessAlive?: (pid: number) => boolean;
  readProcessCmdline?: (pid: number) => string | undefined;
}

/** worker 可能面对的三类 codegraph 写者锁文件：sync 的纯 PID，以及 rebuild/writer 的 JSON 记录 */
const CODEGRAPH_WRITER_LOCK_FILES = ['codegraph.lock', 'rebuild.pid', 'writer.pid'] as const;

/**
 * 从 codegraph 锁文件读取活跃写者 PID。
 *
 * `codegraph.lock` 内容是纯十进制 PID；`rebuild.pid` / `writer.pid` 是 JSON（含 `pid` 字段）。
 * 读不到/格式畸形返回 undefined（按无锁处理，不误删文件）。
 */
function readWriterPid(lockPath: string): number | undefined {
  try {
    const raw = readFileSync(lockPath, 'utf8').trim();
    if (raw === '') return undefined;
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      return Number.isInteger(n) && n > 0 ? n : undefined;
    }
    const parsed = JSON.parse(raw) as { pid?: unknown };
    return typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0
      ? parsed.pid
      : undefined;
  } catch {
    return undefined;
  }
}

/** 默认进程存活判断：`kill(pid, 0)` 成功或 EPERM（存在但无权限）都算存活 */
function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 默认读取 `/proc/<pid>/cmdline`；非 Linux/权限失败返回 undefined，由调用方按保守策略处理 */
function defaultReadProcessCmdline(pid: number): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
  } catch {
    return undefined;
  }
}

/**
 * 判断项目目录是否已有未结束的 codegraph 写者。
 *
 * 不只看锁文件是否存在：容器重启后旧 PID 可能被复用成无关进程；因此 PID 存活后还要用
 * `/proc/<pid>/cmdline` 确认它确实是 codegraph 进程（cmdline 不可读时保守视为活跃，避免误抢）。
 * **只读检测，不删除/不覆盖任何锁文件**——旧任务未结束或超时被杀时，由 codegraph 自身处理陈旧锁，
 * 新任务唯一动作是跳过本轮。
 */
export function hasActiveCodegraphWriter(workdir: string, deps: IndexSyncProbeDeps = {}): boolean {
  const isAlive = deps.isProcessAlive ?? defaultIsProcessAlive;
  const readCmdline = deps.readProcessCmdline ?? defaultReadProcessCmdline;
  for (const name of CODEGRAPH_WRITER_LOCK_FILES) {
    const pid = readWriterPid(join(workdir, '.codegraph', name));
    if (pid === undefined) continue;
    if (!isAlive(pid)) continue;
    const cmdline = readCmdline(pid);
    if (cmdline === undefined || /codegraph/i.test(cmdline)) return true;
  }
  return false;
}

/** 每日索引同步处理器依赖（显式注入便于单测 mock） */
export interface IndexSyncDeps {
  ds: DataSource;
  codegraph: Pick<CodegraphClient, 'sync'>;
  productsRoot: string;
  /** 在途写者探针（默认 hasActiveCodegraphWriter；单测可注入） */
  activeWriter?: (workdir: string) => boolean;
}

/** 一轮每日索引同步的汇总结果（便于日志/测试断言） */
export interface IndexSyncSummary {
  checked: number;
  synced: number;
  skipped: number;
  failed: number;
}

interface IndexSyncCandidate {
  id: number;
  slug: string;
  index_status: string;
  product_slug: string;
}

/**
 * 每日凌晨 2 点的 codegraph 增量索引同步（独立于 SVN watch）。
 *
 * 只扫描 `index_dirty=true` 且未停用的项目；无代码变更的项目根本不会进入候选集，不会调用 codegraph。
 * 每个项目先取与 SVN 同步共用的会话级咨询锁（`SVN_PROJECT_LOCK_KEY`，同键才互得住），再复核
 * disabled/dirty/index_status/db 存在与在途 codegraph 写者；**不抢占、不打断在途任务**。
 * 成功清 `index_dirty`，失败/超时保持 dirty 留待次日重试，不改 `index_status`（避免退化成全量重建）。
 */
export class IndexSyncProcessor {
  constructor(private readonly deps: IndexSyncDeps) {}

  async runDaily(): Promise<IndexSyncSummary> {
    const summary: IndexSyncSummary = { checked: 0, synced: 0, skipped: 0, failed: 0 };
    const candidates = (await this.deps.ds.query(
      `SELECT p.id, p.slug, p.index_status, pr.slug AS product_slug
         FROM projects p
         JOIN products pr ON pr.id = p.product_id
        WHERE p.index_dirty = true AND p.disabled_at IS NULL
        ORDER BY p.id`,
    )) as IndexSyncCandidate[];

    const activeWriter = this.deps.activeWriter ?? hasActiveCodegraphWriter;
    for (const candidate of candidates) {
      summary.checked += 1;
      const workdir = projectWorkdir(this.deps.productsRoot, candidate.product_slug, candidate.slug);
      const runner = this.deps.ds.createQueryRunner();
      let locked = false;
      try {
        await runner.connect();
        const acquired = (await runner.query(
          'SELECT pg_try_advisory_lock($1::int,$2::int) AS ok',
          [SVN_PROJECT_LOCK_KEY, candidate.id],
        )) as Array<{ ok?: boolean }>;
        if (acquired[0]?.ok !== true) {
          summary.skipped += 1;
          await writeAudit(this.deps.ds, candidate.id, 'index', 'info', {
            op: 'sync', trigger: 'daily', phase: 'skip', skip: 'lock-busy',
          });
          continue;
        }
        locked = true;

        // 持锁后复核：扫描到取锁之间可能已被停用/已被别的路径清掉 dirty
        const freshRows = (await this.deps.ds.query(
          'SELECT index_dirty, disabled_at, index_status FROM projects WHERE id=$1',
          [candidate.id],
        )) as Array<{ index_dirty: boolean; disabled_at: Date | null; index_status: string }>;
        const fresh = freshRows[0];
        if (!fresh) {
          summary.skipped += 1;
          continue;
        }
        if (fresh.disabled_at) {
          summary.skipped += 1;
          await writeAudit(this.deps.ds, candidate.id, 'index', 'info', {
            op: 'sync', trigger: 'daily', phase: 'skip', skip: 'disabled',
          });
          continue;
        }
        if (fresh.index_dirty !== true) {
          // 当时代码已无待同步变更：不跑 codegraph
          summary.skipped += 1;
          continue;
        }
        if (fresh.index_status !== 'ready') {
          summary.skipped += 1;
          await writeAudit(this.deps.ds, candidate.id, 'index', 'info', {
            op: 'sync', trigger: 'daily', phase: 'skip', skip: 'index-unavailable',
          });
          continue;
        }
        if (!existsSync(join(workdir, '.codegraph', 'codegraph.db'))) {
          summary.skipped += 1;
          await writeAudit(this.deps.ds, candidate.id, 'index', 'info', {
            op: 'sync', trigger: 'daily', phase: 'skip', skip: 'index-missing',
          });
          continue;
        }
        if (activeWriter(workdir)) {
          // 旧的 codegraph 未结束：不启动新的去打断/抢锁
          summary.skipped += 1;
          await writeAudit(this.deps.ds, candidate.id, 'index', 'info', {
            op: 'sync', trigger: 'daily', phase: 'skip', skip: 'codegraph-running',
          });
          logInfo('index-sync', `项目 ${candidate.id}（${candidate.slug}）已有 codegraph 在途，跳过本轮（不打断）`);
          continue;
        }

        try {
          await this.deps.codegraph.sync(workdir);
          await this.deps.ds.query('UPDATE projects SET index_dirty=false WHERE id=$1', [candidate.id]);
          await writeAudit(this.deps.ds, candidate.id, 'index', 'ok', { op: 'sync', trigger: 'daily' });
          summary.synced += 1;
          logInfo('index-sync', `项目 ${candidate.id}（${candidate.slug}）每日索引同步完成`);
        } catch (err) {
          const message = String((err as Error).message).slice(0, 300);
          await writeAudit(this.deps.ds, candidate.id, 'index', 'error', {
            op: 'sync', trigger: 'daily', message,
          });
          summary.failed += 1;
          logWarn('index-sync', `项目 ${candidate.id}（${candidate.slug}）每日索引同步失败（保持 dirty，次日重试）：${message}`);
        }
      } finally {
        if (locked) {
          try {
            await runner.query('SELECT pg_advisory_unlock($1::int,$2::int) AS ok', [
              SVN_PROJECT_LOCK_KEY,
              candidate.id,
            ]);
          } catch {
            /* 解锁失败不覆盖原始错误；连接断开时咨询锁随会话释放 */
          }
        }
        await runner.release().catch(() => undefined);
      }
    }
    logInfo(
      'index-sync',
      `每日索引同步结束：检查 ${summary.checked}，同步 ${summary.synced}，跳过 ${summary.skipped}，失败 ${summary.failed}`,
    );
    return summary;
  }
}
