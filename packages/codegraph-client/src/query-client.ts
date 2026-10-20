import { spawn } from 'node:child_process';
import { killTree } from './kill-tree';

/** 只读查询面（design doc 第 1 节）：与 CliCodegraphClient 同 spawn 模式，但每查询一个子进程、60s 超时。
 *  命令映射为 change 1 实测：query/callers/callees + --json（--json 前置、位置参数前加 --，防搜索词以 - 开头）。 */
export interface SearchHit { name: string; kind: string; path: string; line: number; endLine: number; language: string; score: number }
export interface SymbolRef { name: string; kind: string; path: string; line: number }
export interface QueryOptions { kind?: string; limit?: number }

const QUERY_TIMEOUT_MS = 60_000;

function parseJson(stdout: string): unknown {
  try { return JSON.parse(stdout); } catch { throw new Error(`codegraph 输出非 JSON：${stdout.slice(0, 120)}`); }
}

export function parseQueryJson(stdout: string): SearchHit[] {
  const arr = parseJson(stdout) as Array<{ node: { name: string; kind: string; filePath: string; startLine: number; endLine?: number; language?: string }; score?: number }>;
  return (Array.isArray(arr) ? arr : []).map((h) => ({
    name: h.node.name, kind: h.node.kind, path: h.node.filePath, line: h.node.startLine,
    endLine: h.node.endLine ?? h.node.startLine, language: h.node.language ?? '', score: h.score ?? 0,
  }));
}

export function parseRefsJson(stdout: string, field: 'callers' | 'callees'): SymbolRef[] {
  const obj = parseJson(stdout) as Record<string, unknown>;
  const list = (Array.isArray(obj[field]) ? obj[field] : []) as Array<{ name: string; kind: string; filePath: string; startLine: number }>;
  return list.map((r) => ({ name: r.name, kind: r.kind, path: r.filePath, line: r.startLine }));
}

/** 影响半径的元素（与 SymbolRef 同型；「变更符号 → 调用方」两层结构复用同一形状） */
export interface ImpactRef { name: string; kind: string; path: string; line: number }

/** `codegraph impact <符号> --json` 的输出：数组字段名叫 **affected**（容易误读成 affected 子命令）。
 *  注意 `affected[0]` 是被查询符号自身（实测 2026-09-18 FGV100：depth=2 时首项即查询符号）。 */
export function parseImpactJson(stdout: string): ImpactRef[] {
  const obj = parseJson(stdout) as Record<string, unknown>;
  const list = (Array.isArray(obj.affected) ? obj.affected : []) as Array<{ name: string; kind: string; filePath: string; startLine: number }>;
  return list.map((r) => ({ name: r.name, kind: r.kind, path: r.filePath, line: r.startLine }));
}

export class CodegraphQueryClient {
  constructor(private readonly binary = 'codegraph') {}

  async query(dir: string, search: string, opts: QueryOptions = {}): Promise<SearchHit[]> {
    const args = ['query', '--json', '-p', dir, '-l', String(opts.limit ?? 20)];
    if (opts.kind) args.push('-k', opts.kind);
    args.push('--', search);
    return parseQueryJson(await this.run(args));
  }

  async callers(dir: string, symbol: string, opts: { limit?: number } = {}): Promise<SymbolRef[]> {
    return parseRefsJson(await this.run(['callers', '--json', '-p', dir, '-l', String(opts.limit ?? 50), '--', symbol]), 'callers');
  }

  async callees(dir: string, symbol: string, opts: { limit?: number } = {}): Promise<SymbolRef[]> {
    return parseRefsJson(await this.run(['callees', '--json', '-p', dir, '-l', String(opts.limit ?? 50), '--', symbol]), 'callees');
  }

  /** 影响半径（design §2.1）：`impact <符号> -d <depth>`，**不是** `affected`（后者找的是受影响的测试文件）。
   *  返回结果已丢弃首项——实测首项就是被查询符号自身，留着会让「变更符号 → 调用方」两层结构里混进自己。 */
  async impact(dir: string, symbol: string, opts: { depth?: number } = {}): Promise<ImpactRef[]> {
    const refs = parseImpactJson(
      await this.run(['impact', '--json', '-p', dir, '-d', String(opts.depth ?? 2), '--', symbol]),
    );
    return refs[0]?.name === symbol ? refs.slice(1) : refs;
  }

  /** 与 cli-client.ts 的 run 同构（spawn 每查询 / 60s 杀进程组 / 非零 reject） */
  private run(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      // detached：同 cli-client——超时只杀 npm shim 会把平台二进制留成孤儿（fg100 每次 impact
      // 超时漏一个，持续吃 I/O），故按独立进程组起、超时按负 pid 杀整组。
      const child = spawn(this.binary, args, {
        env: { ...process.env, LC_ALL: 'C.UTF-8' },
        detached: true,
      });
      let stdout = ''; let stderr = '';
      const timer = setTimeout(() => { killTree(child); reject(new Error(`codegraph 查询超时（60s）：${args[0]}`)); }, QUERY_TIMEOUT_MS);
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
