import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AI_IMPACT_DEFAULT_BUDGET, logInfo, type AIReviewer, type Finding, type ReviewInput } from '@kb/shared';
import { anchorFindings } from './anchor-findings';
import { flattenDiff, formatImpact } from './budget';
import { parseFindings } from './parse-findings';

/** 默认超时：与既有 CLI 客户端同量级；claude 带 MCP 起手慢，给足 5 分钟 */
const DEFAULT_TIMEOUT_MS = 300_000;

/** 注入面缺 `diffBudget` 时的回退值：与 `llm-rag` 同源的默认预算（`KB_AI_DIFF_BUDGET` 的默认值） */
const DEFAULT_DIFF_BUDGET = 4096;

/**
 * codegraph MCP 的启动形状。**实测确认**（本机 codegraph）：
 * - `codegraph mcp` 不存在（`error: unknown command 'mcp'`）；
 * - `codegraph serve --mcp` 才是 stdio MCP 服务；
 * - `-p/--path` 是 **optional**（`uses rootUri from client`）⇒ **不写进 args**，
 *   项目根由 `run` 的 `cwd`（= 初审任务的 `workdir`）确立。
 */
const MCP_CONFIG = JSON.stringify({
  mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'] } },
});

const SYSTEM_PROMPT =
  '你是资深代码评审员。仅基于给定上下文逐条给出结构化 Finding，找不到问题就返回空数组 `[]`。只输出 JSON 数组，不要解释。';

/**
 * `claude-headless` 初审引擎（design §5.2）：把初审委托给本机 `claude` CLI 的一次**非交互单轮**
 * 调用，让它带着 codegraph 的 MCP 工具自己去查代码，而不是由我们把源码塞进 prompt。
 *
 * 四条纪律：
 *
 * 1. **失败一律抛错，绝不返回 `[]`**（T17 口径）：空数组的语义是「AI 看过了，没问题」，
 *    与「AI 没看成」是两件事，T19 靠这个区分 `ai_state='done'` 与 `'unavailable'`。
 *    解析不出任何合法 Finding 同样算失败（与 `LlmRagReviewer` 同一条判据）。
 * 2. **项目根靠 `cwd` 而不是 `--path`**：`codegraph serve --mcp` 的 path 是 optional、
 *    由 client 的 rootUri 提供，把 workdir 塞进 args 等于假定 codegraph 认这个 flag。
 * 3. **`mcp-config` 必须真写进文件**：CLI 只接受文件路径，且文件缺失时它**静默降级成无 MCP**
 *    （没有报错）——那会让初审“成功”但看不到任何源码，是最坏的一种静默。
 *    临时文件落在 `mkdtemp` 目录下，调用结束即删，绝不留进工作副本（products/ 只读）。
 * 4. **代理只走显式配置**：未配 `proxy` 时**摘掉**继承来的 `HTTP_PROXY`，否则「本机恰好在跑代理」
 *    会悄悄改变行为；`NO_PROXY` 始终钉住回环，免得内网端点被代理劫走。
 */
export class ClaudeHeadlessReviewer implements AIReviewer {
  readonly engine = 'claude-headless';

  private readonly workdir: string;
  private readonly proxy: string | undefined;
  private readonly binary: string;
  private readonly timeoutMs: number;
  /**
   * diff 预算。本引擎没有 `contextBudget`——上下文由 MCP 自己取，唯一需要预算的是塞进 prompt 的 diff。
   * **由装配方注入**（`EngineContext.diffBudget`）：写死模块常量会让「预算可配置」在本引擎上变成假的
   * （部署调大 `KB_AI_DIFF_BUDGET` 后两个引擎对同一份 diff 截断不同，T18 审查发现的缺口）。
   * 未注入时才回退 `DEFAULT_DIFF_BUDGET`（既有单测的构造形态不变）。
   */
  private readonly diffBudget: number;
  /**
   * 影响面段落（`formatImpact`）的预算，由装配方注入 `KB_AI_IMPACT_BUDGET`。
   * 与 `diffBudget` 同一条纪律：**注入优先，模块常量只是直接构造引擎时的回退**（见上）。
   */
  private readonly impactBudget: number;
  private readonly run: (args: string[], env: NodeJS.ProcessEnv, cwd?: string) => Promise<string>;

  constructor(deps: {
    /** codegraph MCP 指向的项目索引目录（作为子进程 cwd 确立项目根） */
    workdir: string;
    /** `KB_AI_DIFF_BUDGET`；省略时用默认预算 */
    diffBudget?: number;
    /** `KB_AI_IMPACT_BUDGET`；省略时用默认预算 */
    impactBudget?: number;
    /** `KB_CLAUDE_HEADLESS_PROXY` */
    proxy?: string;
    /** `KB_CLAUDE_BINARY`，默认 'claude' */
    binary?: string;
    /** 注入点，默认 spawn。`cwd` 省略时用 workdir */
    run?: (args: string[], env: NodeJS.ProcessEnv, cwd?: string) => Promise<string>;
    /**
     * 子进程超时。**review 与 health 共用**这一个值（探测不另设更短的上限）：
     * 探测的消费者是 `EngineRegistry.probe`，它连续 2 次失败就换引擎，
     * 给探测更短的超时只会让降级更容易被误触发。
     */
    timeoutMs?: number;
  }) {
    this.workdir = deps.workdir;
    this.diffBudget = deps.diffBudget ?? DEFAULT_DIFF_BUDGET;
    this.impactBudget = deps.impactBudget ?? AI_IMPACT_DEFAULT_BUDGET;
    this.proxy = deps.proxy;
    this.binary = deps.binary ?? 'claude';
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.run = deps.run ?? this.spawnRun();
  }

  async review(input: ReviewInput): Promise<Finding[]> {
    const prompt = this.buildPrompt(input);

    // mcp-config 写入失败不再兜底「不带 --mcp-config」：那会静默退化成无源码初审。
    // 宁可整体失败（T19 落 unavailable），也不接受一次看不见代码的“成功”。
    const dir = await mkdtemp(join(tmpdir(), 'kb-claude-mcp-'));
    const configPath = join(dir, 'mcp.json');
    try {
      await writeFile(configPath, MCP_CONFIG, 'utf8');

      let lastError: unknown;
      // 与 `LlmRagReviewer` 同构：失败给一次机会，仍失败则抛错（T19 靠抛错落 unavailable）。
      // 每次重试都**重跑一次 CLI**：本引擎的重试对象是整条链路（CLI + MCP 会话），
      // 而不是一次文本解析——MCP 起手失败这类故障只有重跑才有意义。
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const raw = await this.invoke(['-p', prompt, '--output-format', 'json', '--mcp-config', configPath]);
          const { findings, emptyArrayAnswer } = parseFindings(extractResult(raw));
          if (findings.length === 0 && !emptyArrayAnswer) throw new Error('claude 输出里没有任何合法 Finding');
          // 与 llm-rag 同一道锚点校验（OPT-07）：越界/非变更文件的路径行号退化为整体意见
          const { findings: anchored, dropped } = anchorFindings(input.diff, findings);
          if (dropped > 0) {
            logInfo('ai', `项目 ${input.projectId} claude-headless 解析：${findings.length} 条意见中 ${dropped} 条行号未命中变更区间，退化为整体意见`);
          }
          return anchored;
        } catch (e) {
          lastError = e;
        }
      }
      // 两次都没成：抛错而不是返回 []——空数组的语义是「看过了，没问题」
      throw new Error(`claude-headless 初审失败（已重试 1 次）：${errorText(lastError).slice(0, 200)}`);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * 健康探测：`<binary> --version`（复用 `timeoutMs`，见构造参数的说明）。
   * **不抛错**——探测面把调用方带崩是最没道理的失败模式，探测不出结论就是宿主的锅。
   * 版本号拿不到（空串 / `command not found` 之类的文本）同样判 false：
   * 「能跑但话不对」说明就绪的不只是二进制本身。
   */
  async health(): Promise<boolean> {
    try {
      // 显式给 cwd：探测不该受调用方进程当前目录影响（也不必要求 workdir 存在）
      const out = await this.run(['--version'], this.childEnv(), this.workdir);
      return /\d+\.\d+/.test(out);
    } catch {
      return false;
    }
  }

  /** CLI 一次调用：非零退出 / 超时一律抛错，stderr 归入错误信息（子进程失败时 stdout 常为空） */
  private async invoke(args: string[]): Promise<string> {
    try {
      return await this.run(args, this.childEnv(), this.workdir);
    } catch (e) {
      throw new Error(`claude 调用失败：${errorText(e).slice(0, 300)}`);
    }
  }

  /**
   * 子进程环境：继承父进程（PATH/HOME 不可丢），代理按显式配置覆盖。
   * 未配代理时**显式 delete** 掉继承来的大写代理变量：`{ ...process.env }` 会原样带过去。
   */
  private childEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C.UTF-8', NO_PROXY: '127.0.0.1,localhost' };
    if (this.proxy !== undefined) {
      env.HTTP_PROXY = this.proxy;
      env.HTTPS_PROXY = this.proxy;
    } else {
      delete env.HTTP_PROXY;
      delete env.HTTPS_PROXY;
    }
    return env;
  }

  /**
   * 初审 prompt：diff + 影响面（与 `LlmRagReviewer` 同用预算纯函数）。
   *
   * **检索回的源码不进 prompt**——这正是本引擎与 `llm-rag` 的分工：它通过 codegraph MCP
   * 自己去查。硬塞一份反而可能让模型以为「没有别的代码可看」，把 MCP 的作用抵消掉。
   * 输出模板必须写进 prompt：CLI 是非交互单轮，没有别的渠道告诉它要什么形状。
   */
  private buildPrompt(input: ReviewInput): string {
    const sections = [
      SYSTEM_PROMPT,
      '',
      '上下文：',
      '',
      '## 变更 diff',
      flattenDiff(input.diff, this.diffBudget) || '（无 diff）',
      '',
      '## 影响面（变更符号 → 调用方）',
      formatImpact(input.impact, this.impactBudget) || '（无影响面信息）',
      '',
      '需要更多上下文时用项目索引查询（codegraph MCP 工具）。',
      '',
      '请输出 Finding 数组，每项字段 `path`/`line`/`severity`(info|warn|error)/`message`/`evidence`(可选)。',
    ];
    return sections.join('\n');
  }

  /**
   * 默认 `run`：`spawn` + 收集 stdout + 超时 `SIGKILL`。
   * 超时后**抛错**而不是返回半截 stdout——半截输出会走到解析层，把一个基础设施故障伪装成模型输出坏。
   */
  private spawnRun(): (args: string[], env: NodeJS.ProcessEnv, cwd?: string) => Promise<string> {
    return (args, env, cwd) =>
      new Promise<string>((resolve, reject) => {
        const child = spawn(this.binary, args, { env, cwd: cwd ?? this.workdir, stdio: ['ignore', 'pipe', 'pipe'] });

        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let settled = false;

        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
        }, this.timeoutMs);

        const finish = (fn: () => void): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn();
        };

        child.stdout.on('data', (c: Buffer) => {
          stdout += c.toString('utf8');
        });
        child.stderr.on('data', (c: Buffer) => {
          stderr += c.toString('utf8');
        });
        child.on('error', (e) => finish(() => reject(e)));
        child.on('close', (code) => {
          finish(() => {
            if (timedOut) reject(new Error(`claude 调用超时（${this.timeoutMs}ms）`));
            else if (code !== 0) reject(new Error(`claude 退出码 ${code}：${stderr.trim().slice(0, 300)}`));
            else resolve(stdout);
          });
        });
      });
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * `claude --output-format json` 的 stdout 是**信封**：`{ type, subtype, result, … }`，
 * 模型正文在 `result` 里。直接对整段 stdout 调 `parseFindings` 会永远失败——信封是对象，
 * 而解析层只认裸数组（会以「没有 JSON 数组」抛错）。
 *
 * 信封本身不是 JSON（CLI 报错文本 / 被截断）→ 抛错并把原文带进信息：
 * 这类故障的排查线索全在原文里（如 MCP server 启动失败）。
 */
function extractResult(raw: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`claude 输出不是 JSON（可能 CLI 报错或被截断）：${raw.trim().slice(0, 300)}`);
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('claude 输出的 JSON 不是对象信封');

  const result = (parsed as { result?: unknown }).result;
  if (typeof result !== 'string') throw new Error('claude 输出的 JSON 信封里没有字符串 result 字段');
  return result;
}
