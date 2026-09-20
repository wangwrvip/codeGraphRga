import { spawn } from 'node:child_process';
import type { ContextSnippet } from '@kb/shared';

/**
 * `codegraph node` 输出的适配层（解析纯函数 + 命令参数），2026-09-18 对 FGV100 实测固定。
 *
 * 实测输出形态（markdown）：
 * ```
 * **picStore_DISK** (function)
 * **Location:** libStore/StorePicMgr.c:513
 * ```c
 * 513	<int picStore_DISK(...)>
 * ```
 * **Trail — ...**
 * **Calls →** ...
 * ```
 * 行号前缀是 **`<行号> + TAB`**（不是对齐空格，所以不能用 `\s+` 剥——源码自身的
 * 行首 TAB 缩进会被连带吃掉）。
 *
 * ## 两类「没有片段」必须区分
 *
 * - **命令失败**（非 0 退出、超时、二进制不存在）：`contextProvider` 侧一律吞掉返回 `[]`——
 *   上下文可空，不阻塞初审（简报/设计意图）。
 * - **不是 codegraph 的输出**（无 `Location:` 行，如 `Symbol "X" not found`）：返回 `[]`。
 *   这是**正常答案**（这个符号在索引里没有源码），不是故障。
 * - **是 codegraph 的输出但抠不出源码**（前面有 `Location:`，后面却对不上格式）：**抛错**。
 *   这条最关键：格式一旦漂移，若也返回 `[]`，整条链路会静默退化成「初审永远没有源码上下文」
 *   而无任何信号。抛错让调用方能把漂移暴露出来。
 *   落点：`LlmRagReviewer.buildUserPrompt` 的 catch——**记一条 `console.warn` 后仍返回 `[]`**
 *   （「不阻塞初审」与「可观测」同时成立）。本层只负责抛，**发信号是那层的职责**；
 *   若 T19 的 context-provider 改为经别处取上下文，信号也必须一并搬过去。
 */
export class UnparsableCodegraphOutputError extends Error {
  constructor(detail: string) {
    super(`codegraph 输出无法解析（格式可能已漂移）：${detail}`);
    this.name = 'UnparsableCodegraphOutputError';
  }
}

const LOCATION = /^\*\*Location:\*\*\s+(.+):(\d+)\s*$/;
/** 围栏开/闭：``` 或 ```c / ```cpp … */
const FENCE = /^```/;
/** 源码行前缀：行号 + TAB（TAB 后按「贪婪」取，源码自身的首尾空白才不会被吃掉） */
const LINE_PREFIX = /^(\d+)\t(.*)$/;

/** `codegraph node <symbol> -p <项目目录>`（实测用法，见 `codegraph node --help`） */
export function codegraphNodeArgs(symbol: string, projectDir: string): string[] {
  return ['node', symbol, '-p', projectDir];
}

/** 逐行剥掉行尾 CR（输出在 Windows 上会是 CRLF；CR 混进 text 会污染 prompt 与行锚点） */
const stripCr = (l: string): string => (l.endsWith('\r') ? l.slice(0, -1) : l);

/**
 * 解析 `codegraph node` 的 stdout → `ContextSnippet[]`。
 *
 * 只产出**一个**片段：该命令就是为「一个符号的源码」设计的，产出多条会让调用方
 * 以为拿到了别的符号。围栏之后的 Trail 段（`Calls →` / `Called by ←`）是导航信息、
 * 不是源码，不进 `text`。
 */
export function parseCodegraphNodeOutput(stdout: string): ContextSnippet[] {
  const lines = stdout.split('\n').map(stripCr);

  let locationAt = -1;
  let path: string | undefined;
  let line: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    const m = LOCATION.exec(lines[i]);
    if (m) {
      locationAt = i;
      path = m[1].trim();
      line = Number(m[2]);
      break;
    }
  }
  // 不是 codegraph 的输出（not found / 空 / 别的东西）：没有 Location 就没什么可解析的
  if (locationAt === -1 || path === undefined || line === undefined) return [];

  const fenceStart = lines.findIndex((l, i) => i > locationAt && FENCE.test(l));
  if (fenceStart === -1) throw new UnparsableCodegraphOutputError('有 Location 但没有 ``` 围栏');

  const source: string[] = [];
  for (let i = fenceStart + 1; i < lines.length; i++) {
    if (FENCE.test(lines[i])) {
      const text = source.join('\n');
      if (text.length === 0) throw new UnparsableCodegraphOutputError('围栏内没有源码行');
      return [{ path, line, text }];
    }
    const m = LINE_PREFIX.exec(lines[i]);
    if (!m) throw new UnparsableCodegraphOutputError(`围栏内第 ${i - fenceStart} 行缺少「行号+TAB」前缀`);
    source.push(m[2]);
  }
  throw new UnparsableCodegraphOutputError('围栏没有闭合');
}

/** 可注入的 CLI 执行面：参数 → stdout。生产注入 `spawnCliRunner` 的产物，测试注入 fake */
export type CliRunner = (args: string[]) => Promise<string>;

/** 与 codegraph-client 查询同一超时口径：单次调用 60s 上限 */
const CLI_TIMEOUT_MS = 60_000;

/**
 * spawn 封装（与 codegraph-client 的 `run` 同构）：每调用一个子进程、60s SIGKILL 超时、
 * `LC_ALL=C.UTF-8`（codegraph 输出的行号/围栏解析依赖稳定的环境行为）、非零退出 reject
 * 带 stderr 摘要。默认二进制 `codegraph`；命令失败（Error）原样上抛——**吞错与记审计
 * 是调用方的职责**，本层不做任何降级。
 */
export function spawnCliRunner(binary = 'codegraph'): CliRunner {
  return (args: string[]) =>
    new Promise((resolve, reject) => {
      const child = spawn(binary, args, { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`codegraph 调用超时（60s）：${args[0]}`));
      }, CLI_TIMEOUT_MS);
      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve(stdout);
        reject(new Error(`codegraph ${args[0]} 失败（exit=${code}）：${stderr.slice(0, 300)}`));
      });
    });
}

/**
 * 取一个符号的源码片段：`run(codegraphNodeArgs(symbol, workdir))` → `parseCodegraphNodeOutput`。
 * 解析纪律不变（唯一解析器）：not found → `[]`（正常答案）；有 Location 但对不上格式 →
 * `UnparsableCodegraphOutputError` 照抛；命令失败（Error）原样上抛由调用方记审计。
 * 调用方是 qa.service（T9 逐符号调用并逐个 catch）与 mcp 的 kb_explore（T12）。
 */
export async function codegraphNode(run: CliRunner, workdir: string, symbol: string): Promise<ContextSnippet[]> {
  return parseCodegraphNodeOutput(await run(codegraphNodeArgs(symbol, workdir)));
}
