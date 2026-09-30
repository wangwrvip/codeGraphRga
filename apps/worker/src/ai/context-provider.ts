import { spawn } from 'node:child_process';
import type { DataSource } from 'typeorm';
import type { ContextSnippet, ReviewInput } from '@kb/shared';
import { logInfo, logWarn } from '@kb/shared';
import { UnparsableCodegraphOutputError, codegraphNodeArgs, parseCodegraphNodeOutput } from './codegraph-source';
import { writeAudit } from '../sync/audit';

/**
 * 每次初审最多取几个变更符号的源码。
 *
 * 一个符号 = 一次 `codegraph` 进程（冷启动 + 查索引），提交大了不设上限就会把初审拖成分钟级；
 * 5 个足够覆盖「这次改动的主要函数」，其余上下文由影响面段落与 diff 承担。
 */
export const MAX_CONTEXT_SYMBOLS = 5;

/** 单个 `codegraph node` 的上限（与 T5 的 `codegraph status` 同量级） */
const DEFAULT_TIMEOUT_MS = 60_000;

/** `codegraph node` 的进程面（注入点，测试用假 run；生产用 spawn） */
export type CodegraphNodeRun = (args: string[], cwd: string) => Promise<string>;

export interface ContextProviderDeps {
  ds: DataSource;
  /** 注入点，默认 spawn；测试注入假 run 即可覆盖全部分支 */
  run?: CodegraphNodeRun;
  timeoutMs?: number;
  maxSymbols?: number;
}

export type ContextProvider = (input: ReviewInput, workdir: string) => Promise<ContextSnippet[]>;

/**
 * 源码上下文取回层：把「本次变更命中的符号」逐个交给 `codegraph node <symbol> -p <workdir>`
 * 取回源码片段。
 *
 * ## 三条纪律
 *
 * 1. **解析层只有一份**：输出→片段的解析全交给 T17 的 `parseCodegraphNodeOutput` /
 *    `codegraphNodeArgs`（`codegraph-source.ts`）。本层**不另写一套**——两份解析必然漂移，
 *    而漂移的后果是「初审悄悄看不到源码」，正是本 change 反复防的静默降级。
 * 2. **取不到上下文不阻塞初审**（设计意图）：命令失败、符号未找到都返回 `[]`。
 *    但「不阻塞」不等于「可以无声」——见下一条。
 * 3. **信号必须落到生产可查的地方**（T17 审查 I-1 的保留意见）：T17 的 `LlmRagReviewer`
 *    在 `contextProvider` 抛错时只 `console.warn`，那只到「有信号」，是否有人看取决于
 *    部署侧收不收 worker stdout。本层是能碰 DB 的那一层，因此**在这里写审计**
 *    （`ai/info{reason:'context-unavailable'}`）：`drift`（格式漂移）与 `failed`（命令失败）
 *    分开计数——前者意味着 `codegraph` 的输出格式可能已经变了，运维据此能在页面上查出来。
 *
 * 审计**每次调用至多一条**（而非每个符号一条）：一次初审里 5 个符号全查不到就会写 5 条，
 * 把 `sync_events` 刷成噪声，反而没人看。
 */
export function createContextProvider(deps: ContextProviderDeps): ContextProvider {
  const run = deps.run ?? spawnCodegraphNode(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxSymbols = deps.maxSymbols ?? MAX_CONTEXT_SYMBOLS;

  return async (input: ReviewInput, workdir: string): Promise<ContextSnippet[]> => {
    const symbols = changedSymbols(input, maxSymbols);
    // 没有变更符号可查（影响面 unavailable / 文件级降级）：这不是失败，是「本来就没有可查的」
    if (symbols.length === 0) return [];

    const startedAt = Date.now();
    const snippets: ContextSnippet[] = [];
    let failed = 0;
    let drift = 0;

    for (const symbol of symbols) {
      try {
        // cwd 一并给 workdir：`-p` 已指明索引目录，cwd 只是让 codegraph 的其它相对路径也落在项目内
        snippets.push(...parseCodegraphNodeOutput(await run(codegraphNodeArgs(symbol, workdir), workdir)));
      } catch (e) {
        if (e instanceof UnparsableCodegraphOutputError) {
          drift += 1;
          logWarn('ai', `项目 ${input.projectId} codegraph 输出无法解析（格式可能已漂移）：${e.message}`);
        } else {
          failed += 1;
          logWarn('ai', `项目 ${input.projectId} 取符号 ${symbol} 的源码失败：${errorText(e)}`);
        }
      }
    }

    if (failed + drift > 0) await auditUnavailable(deps.ds, input.projectId, symbols.length, failed, drift);
    // 每次检索一条汇总（5 个符号 = 5 个 codegraph 进程，逐符号打日志会刷屏；失败明细已在上面各自记过）
    logInfo(
      'ai',
      `项目 ${input.projectId} 上下文检索：${symbols.length} 个符号取回 ${snippets.length} 条片段` +
        (failed + drift > 0 ? `（失败 ${failed}，漂移 ${drift}）` : '') +
        `，耗时 ${Date.now() - startedAt}ms`,
    );
    return snippets;
  };
}

/**
 * 本次变更命中的符号名（去重、保序、截断到上限）。
 *
 * 只取 `impact.files[].symbols`（变更符号），**不取 callers**：调用方往往在别的文件里、
 * 数量也更多，把它们也取回来会挤掉变更符号自己的源码。取不到影响面时自然返回空数组。
 */
function changedSymbols(input: ReviewInput, maxSymbols: number): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const file of input.impact.files) {
    for (const symbol of file.symbols) {
      const name = symbol.name?.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
      if (names.length >= maxSymbols) return names;
    }
  }
  return names;
}

/**
 * 记一条「上下文取不回来」的审计。
 *
 * 审计自身失败**不得**影响初审（与 `NotifyProcessor.audit` / `ReviewProcessor.audit` 同款兜底）：
 * 记账写不进去不构成「这次初审没有源码可看」的额外理由。
 */
async function auditUnavailable(ds: DataSource, projectId: number, symbols: number, failed: number, drift: number): Promise<void> {
  try {
    await writeAudit(ds, projectId, 'ai', 'info', { reason: 'context-unavailable', symbols, failed, drift });
  } catch (e) {
    logWarn('ai', `项目 ${projectId} 上下文审计未写入：${errorText(e)}`);
  }
}

/** 默认进程面：`spawn` + 收 stdout + 超时 `SIGKILL`（与既有 CLI 客户端同构） */
function spawnCodegraphNode(timeoutMs: number): CodegraphNodeRun {
  return (args, cwd) =>
    new Promise<string>((resolve, reject) => {
      const child = spawn('codegraph', args, { cwd, env: { ...process.env, LC_ALL: 'C.UTF-8' } });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`codegraph 超时（>${timeoutMs}ms）：${args.join(' ')}`));
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        // 非零退出**抛错**（由调用方计入 failed）：stdout 常为空，静默当成「没找到符号」会把
        // 「索引库坏了」误判成「这个符号没源码」
        if (code === 0) return resolve(stdout);
        reject(new Error(`codegraph ${args[0]} 失败（exit=${code}）：${stderr.slice(0, 200)}`));
      });
    });
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
