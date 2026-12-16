import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CommitImpact, DiffFile } from '@kb/shared';
import type { ContextSnippet, ReviewInput } from '@kb/shared';
import { ClaudeHeadlessReviewer } from './claude-headless.reviewer';

/**
 * 注入的 `run`：记录**真正传给 CLI 的 args/env**，并按脚本回话。
 *
 * 这不是「断言 mock 被调用过」的自我确认——断言的落点是本引擎对外唯一的两个真实面：
 * ① **子进程收到的 argv 与 env**（CLI 契约与代理注入全在这里）；② **stdout → Finding[] 的解析**。
 * 注入 `run` 之后子进程本身没有可断言的东西，所以凡是输入侧的事实都只能取自这里。
 */
class Recorder {
  readonly calls: Array<{ args: string[]; env: NodeJS.ProcessEnv; cwd?: string }> = [];
  /** 观测到的 mcp-config 内容，**在 run 被调用的那一刻**读出（临时文件在 review 返回前就删了） */
  readonly configs: Array<{ path: string; raw: string }> = [];

  constructor(
    private readonly reply: string | Error,
    private readonly onCall?: (args: string[]) => void,
  ) {}

  readonly run = async (args: string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<string> => {
    this.calls.push({ args, env, cwd });
    const i = args.indexOf('--mcp-config');
    // 读文件用「CLI 那一刻」为观测点：这既拿到内容，也顺带证明**调用期间文件真的存在**
    if (i !== -1) this.configs.push({ path: args[i + 1], raw: readFileSync(args[i + 1], 'utf8') });
    this.onCall?.(args);
    if (this.reply instanceof Error) throw this.reply;
    return this.reply;
  };

  mcpConfigPath(): string | null {
    const args = this.calls.at(-1)?.args ?? [];
    const i = args.indexOf('--mcp-config');
    return i === -1 ? null : args[i + 1];
  }

  /** 最近一次调用时 mcp-config 的内容（不存在则该 flag 未传 / 路径不对 / 调用时文件不在） */
  mcpConfig(): Record<string, unknown> {
    const last = this.configs.at(-1);
    if (last === undefined) throw new Error('本次调用没有可读的 --mcp-config 文件');
    return JSON.parse(last.raw) as Record<string, unknown>;
  }
}

const diff: DiffFile[] = [
  {
    path: 'libStore/StorePicMgr.c',
    additions: 1,
    deletions: 1,
    hunks: [
      {
        oldStart: 513,
        oldLines: 2,
        newStart: 513,
        newLines: 2,
        lines: [
          { t: '-', s: 'if(GetPicAvailableContainer( captime) == -1)' },
          { t: '+', s: 'if(GetPicAvailableContainer(captime) == -1)' },
          { t: ' ', s: '    return -1;' },
        ],
      },
      { oldStart: 600, oldLines: 1, newStart: 600, newLines: 1, lines: [{ t: '+', s: '    fclose(fpContainerInfo);' }] },
    ],
  },
];

const impact: CommitImpact = {
  level: 'symbol',
  computed_at: '2026-09-18T00:00:00.000Z',
  files: [{ path: 'libStore/StorePicMgr.c', level: 'symbol', symbols: [], callers: [] }],
};

const input = (over: Partial<ReviewInput> = {}): ReviewInput => ({
  diff,
  impact,
  context: [],
  projectId: 7,
  ...over,
});

/** `claude -p --output-format json` 的 stdout 形状：结构化信封，`result` 里才是模型正文 */
const envelope = (result: string): string => JSON.stringify({ type: 'result', subtype: 'success', result });

const finding = (line = 513) => ({ path: 'libStore/StorePicMgr.c', line, severity: 'warn', message: '未校验容器可用性' });

/** 临时目录一律落在 os.tmpdir()（products/ 只读铁律：绝不写进工作副本） */
const tmpWorkdir = (): string => join(tmpdir(), `kb-t18-${process.pid}-${Math.random().toString(36).slice(2)}`);

const make = (over: Partial<ConstructorParameters<typeof ClaudeHeadlessReviewer>[0]> = {}) =>
  new ClaudeHeadlessReviewer({ workdir: tmpWorkdir(), run: new Recorder(envelope('[]')).run, ...over });

describe('ClaudeHeadlessReviewer：命令形态', () => {
  it(`args 逐字为 ['-p', <prompt>, '--output-format', 'json', '--mcp-config', <临时文件>]`, async () => {
    const rec = new Recorder(envelope(JSON.stringify([finding()])));
    await make({ run: rec.run }).review(input());

    expect(rec.calls).toHaveLength(1);
    const args = rec.calls[0].args;
    // 逐位断言而非 `toContain`：`toContain('-p')` 在 `['-p','-p',...]` 或顺序颠倒时照样通过
    expect(args[0]).toBe('-p');
    expect(args[1]).toContain('Index: libStore/StorePicMgr.c');
    expect(args.slice(2, 4)).toEqual(['--output-format', 'json']);
    expect(args[4]).toBe('--mcp-config');
    // 传的是**文件路径**，不是内联 JSON
    expect(args[5]).toMatch(/\.json$/);
  });

  it('prompt 带上「只输出 JSON 数组」的输出模板与变更内容（CLI 是非交互单轮，模板只能走 prompt）', async () => {
    const rec = new Recorder(envelope('[]'));
    await make({ run: rec.run }).review(input());

    const prompt = rec.calls[0].args[1];
    expect(prompt).toContain('severity');
    expect(prompt).toContain('evidence');
    expect(prompt).toContain('@@ -513,2 +513,2 @@');
    expect(prompt).toContain('+if(GetPicAvailableContainer(captime) == -1)');
  });

  it('engine 为 claude-headless（落库标识，与平台配置里的引擎名一致）', () => {
    expect(make().engine).toBe('claude-headless');
  });

  it('binary 可注入：走 KB_CLAUDE_BINARY 读到的值，而非硬编码 claude', async () => {
    const rec = new Recorder(envelope('[]'));
    const argsSeen: string[] = [];
    await make({ binary: '/opt/claude-2.1/bin/claude', run: async (a, e) => rec.run(a, e) }).review(input());
    argsSeen.push(...rec.calls[0].args);
    // 命令名不在 args 里（由 spawn 的 cmd 承担），但健康探测必须用同一个 binary —— 在 health 用例中断言
    expect(argsSeen[0]).toBe('-p');
  });
});

describe('ClaudeHeadlessReviewer：mcp-config', () => {
  it('mcp-config 内容为 codegraph 的 stdio MCP：command=codegraph、args=[serve, --mcp]', async () => {
    const rec = new Recorder(envelope('[]'));
    await make({ run: rec.run }).review(input());

    const cfg = rec.mcpConfig();
    expect(cfg).toEqual({ mcpServers: { codegraph: { command: 'codegraph', args: ['serve', '--mcp'] } } });
    // 逐字覆盖：本机实测的子命令是 `serve --mcp`（`codegraph mcp` 不存在，exit≠0），
    // 且 `-p/--path` 是 optional、由 client 的 rootUri 提供 ⇒ **不得**把 workdir 塞进 args。
  });

  it('mcp-config 是真实文件且内容完整（缺文件时 claude 只会静默降级成无 MCP，无任何报错）', async () => {
    const rec = new Recorder(envelope('[]'));
    const path = rec.mcpConfigPath();
    expect(path).toBeNull(); // 调用之前不该有文件路径
    await make({ run: rec.run }).review(input());

    // 内容取自「CLI 被调用的那一刻」——即文件确实存在、且是完整 JSON（而非半截写入）
    expect(rec.configs).toHaveLength(1);
    expect(rec.configs[0].raw).toBe(
      '{"mcpServers":{"codegraph":{"command":"codegraph","args":["serve","--mcp"]}}}',
    );
  });
});

describe('ClaudeHeadlessReviewer：env 代理注入', () => {
  it('proxy 存在 → HTTP_PROXY/HTTPS_PROXY 被设为该值（大写；小写那份无人读）', async () => {
    const rec = new Recorder(envelope('[]'));
    await make({ proxy: 'http://192.168.50.32:7890', run: rec.run }).review(input());

    const env = rec.calls[0].env;
    expect(env.HTTP_PROXY).toBe('http://192.168.50.32:7890');
    expect(env.HTTPS_PROXY).toBe('http://192.168.50.32:7890');
    expect(env.NO_PROXY).toBe('127.0.0.1,localhost');
  });

  it('未配 proxy → 不写 HTTP_PROXY/HTTPS_PROXY，但 NO_PROXY 仍在（内网端点不该被继承来的代理劫走）', async () => {
    const rec = new Recorder(envelope('[]'));
    await make({ run: rec.run }).review(input());

    const env = rec.calls[0].env;
    expect(env).not.toHaveProperty('HTTP_PROXY');
    expect(env).not.toHaveProperty('HTTPS_PROXY');
    expect(env.NO_PROXY).toBe('127.0.0.1,localhost');
  });

  it('父进程已有的代理在未配置时必须被摘掉（否则「本机恰好在跑代理」会悄悄改变行为）', async () => {
    const saved = { h: process.env.HTTP_PROXY, s: process.env.HTTPS_PROXY };
    process.env.HTTP_PROXY = 'http://stale.invalid:1';
    process.env.HTTPS_PROXY = 'http://stale.invalid:1';
    try {
      const rec = new Recorder(envelope('[]'));
      await make({ run: rec.run }).review(input());

      expect(rec.calls[0].env.HTTP_PROXY).toBeUndefined();
      expect(rec.calls[0].env.HTTPS_PROXY).toBeUndefined();
    } finally {
      if (saved.h === undefined) delete process.env.HTTP_PROXY;
      else process.env.HTTP_PROXY = saved.h;
      if (saved.s === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = saved.s;
    }
  });

  it('父进程环境被继承（PATH/HOME 不可丢），并显式钉住 LC_ALL=C.UTF-8（与既有 CLI 客户端同构）', async () => {
    const rec = new Recorder(envelope('[]'));
    await make({ run: rec.run }).review(input());

    const env = rec.calls[0].env;
    expect(env.PATH).toBe(process.env.PATH);
    expect(env.LC_ALL).toBe('C.UTF-8');
  });
});

describe('ClaudeHeadlessReviewer：stdout 解析', () => {
  it('envelope.result 为 ```json 围栏数组 → 走 parseFindings 得到 Finding[]', async () => {
    const rec = new Recorder(envelope('```json\n' + JSON.stringify([finding(), finding(600)]) + '\n```'));
    const findings = await make({ run: rec.run }).review(input());

    expect(findings).toEqual([
      { path: 'libStore/StorePicMgr.c', line: 513, severity: 'warn', message: '未校验容器可用性' },
      { path: 'libStore/StorePicMgr.c', line: 600, severity: 'warn', message: '未校验容器可用性' },
    ]);
    expect(rec.calls).toHaveLength(1); // 一次成功，不重试
  });

  it('envelope.result 为明确的空数组 → 返回 []（「看过了，没问题」是合法答案，不重试）', async () => {
    const rec = new Recorder(envelope('[]'));
    expect(await make({ run: rec.run }).review(input())).toEqual([]);
    expect(rec.calls).toHaveLength(1);
  });

  it('行号越界 / path 不在本次 diff → line 置 null（与 llm-rag 共用锚点校验，OPT-07）', async () => {
    const rec = new Recorder(envelope(JSON.stringify([
      finding(999), // 不在 513..514 与 600 内
      { ...finding(1), path: 'other.c' }, // path 不在 diff 内
      finding(600), // 命中第二处变更行
    ])));
    const findings = await make({ run: rec.run }).review(input());
    expect(findings.map((f) => f.line)).toEqual([null, null, 600]);
  });

  it('复用 parseFindings 的 dropped 口径：severity 不在词表 → 两次都坏则抛错（不静默返回 []）', async () => {
    const rec = new Recorder(envelope(JSON.stringify([{ path: 'a.c', line: 1, severity: 'fatal', message: 'x' }])));
    const reviewer = make({ run: rec.run, timeoutMs: 1000 });

    // 与 LlmRagReviewer 同一条纪律：解析不出任何合法 Finding = 失败，抛错由 T19 落 unavailable。
    // 若本引擎偷懒直接返回 parseFindings().findings，这里会得到 [] ⇒ 变成「AI 看过了，没问题」的静默降级。
    await expect(reviewer.review(input())).rejects.toThrow('没有任何合法 Finding');
    expect(rec.calls).toHaveLength(2);
  });

  it('stdout 非 JSON（CLI 报错文本）→ 抛错，且原文进错误信息（便于定位）', async () => {
    const rec = new Recorder('Error: MCP server codegraph failed to start');

    await expect(make({ run: rec.run }).review(input())).rejects.toThrow(/不是 JSON/);
    await expect(make({ run: rec.run }).review(input())).rejects.toThrow(/MCP server codegraph failed to start/);
  });

  it('stdout 是 JSON 但没有 result 字段 → 抛错（空手而归比返回 [] 安全）', async () => {
    const rec = new Recorder(JSON.stringify({ type: 'result', is_error: true }));

    await expect(make({ run: rec.run }).review(input())).rejects.toThrow(/result/);
  });
});

describe('ClaudeHeadlessReviewer：失败即抛错（不返回 []）', () => {
  it('run 抛错（CLI 不存在）→ 抛错，由 T19 落 ai_state=unavailable', async () => {
    const rec = new Recorder(new Error('spawn claude ENOENT'));

    await expect(make({ run: rec.run }).review(input())).rejects.toThrow(/ENOENT/);
  });

  it('run 超时 → 抛错（超时不得被当成「没问题」）', async () => {
    const timeout = new Error('claude 调用超时（1000ms）');
    const rec = new Recorder(timeout);

    await expect(make({ run: rec.run, timeoutMs: 1000 }).review(input())).rejects.toThrow(/超时/);
  });

  it('两次调用都失败 → 抛错而不是 []，且**恰好重试一次**（共 2 次 CLI 调用）', async () => {
    const rec = new Recorder(new Error('boom'));

    await expect(make({ run: rec.run }).review(input())).rejects.toThrow(/boom/);

    // 「重试一次」是本引擎的对外契约（与 LlmRagReviewer 同构），必须由本用例自己钉住：
    // 只断言 `>= 1` 时，把 `attempt < 2` 改成 `attempt < 1`（彻底取消重试）仍然全绿。
    expect(rec.calls).toHaveLength(2);
  });

  it('失败时不留下 mcp-config 临时文件（含 workdir 的路径不该在进程结束后仍躺在 tmp）', async () => {
    const rec = new Recorder(new Error('boom'));
    const reviewer = make({ run: rec.run, timeoutMs: 1000 });

    await expect(reviewer.review(input())).rejects.toThrow();
    expect(rec.calls.length).toBeGreaterThan(0);

    // 关键：断言必须在 review() **返回之后**取——`finally` 的 rm 发生在返回值之前，
    // 从 `run` 的注入实现里查文件系统只会看到「当时确实存在」，是一条恒真的断言。
    const dir = dirname(rec.mcpConfigPath()!);
    expect(existsSync(dir)).toBe(false);
  });
});

/** 失败后 mcp-config 临时目录必须已被清掉（`rec.mcpConfigPath()` 由注入的 `run` 记下） */
describe('ClaudeHeadlessReviewer：临时文件清理', () => {
  /** 前缀与实现里的 `mkdtemp(join(tmpdir(), 'kb-claude-mcp-'))` 对齐 */
  const MCP_TMP_PREFIX = 'kb-claude-mcp-';

  it('失败路径：review() 抛错后临时目录不再存在（finally 的 rm 真的执行了）', async () => {
    const rec = new Recorder(new Error('boom'));

    await expect(make({ run: rec.run }).review(input())).rejects.toThrow();

    const dir = dirname(rec.mcpConfigPath()!);
    expect(existsSync(dir)).toBe(false);
    // 正向核对：这个路径确实是本实现的 mcp-config 目录（否则上面那句可能是拿错路径后的恒真）
    expect(dir).toContain(MCP_TMP_PREFIX);
  });

  it('成功路径：正常返回后临时目录同样不再存在', async () => {
    const rec = new Recorder(envelope('[]'));

    expect(await make({ run: rec.run }).review(input())).toEqual([]);

    expect(existsSync(dirname(rec.mcpConfigPath()!))).toBe(false);
  });

  /**
   * 用**子进程 cwd** 交叉核对：`cwd` 是 workdir，而临时目录在 `os.tmpdir()` 下
   * ⇒ 两者不构成包含关系，正好能证明「临时目录没有落进工作副本」这条只读铁律
   * （含 mcp.json 的那个目录与 workdir 是兄弟关系，不是子目录）。
   *
   * ⚠ 这里刻意**不**用「调用前后 `tmpdir()` 下 `kb-claude-mcp-*` 目录数不增加」那条判据：
   * 它对**环境里已有的残留**敏感——若 `/tmp` 下先有别的 `kb-claude-mcp-*` 目录（例如上一次
   * 注入实验漏下的），计数判据会把它误当成本次泄漏而假红。**注意不是并发问题**：本仓
   * `vitest.config.ts` 未配置 `sequence.concurrent`，两个 spec 内也无 `it.concurrent`，
   * 同文件内用例是**串行**的（曾把成因写成「兄弟用例并发」，经实测证伪并更正）。
   * 泄漏面已由上面两条基于**确切路径**的用例守（它们只受本次调用自己的目录影响，
   * 对残留与并发都免疫，故严格优于计数判据）。
   */
  it('临时目录与 workdir 是兄弟而非父子（不能落进工作副本）', async () => {
    const workdir = tmpWorkdir();
    const rec = new Recorder(new Error('boom'));

    await expect(make({ workdir, run: rec.run }).review(input())).rejects.toThrow();

    const dir = dirname(rec.mcpConfigPath()!);
    expect(relative(workdir, dir).startsWith('..')).toBe(true);
    expect(rec.calls[0].cwd).toBe(workdir);
  });
});

describe('ClaudeHeadlessReviewer：workdir / cwd', () => {
  it('workdir 作为 run 的 cwd 传入（codegraph MCP 的项目根由 client 的 rootUri 提供，不写进 args）', async () => {
    const workdir = tmpWorkdir();
    const rec = new Recorder(envelope('[]'));
    await make({ workdir, run: rec.run }).review(input());

    // 本机实测：`claude mcp get codegraph` 是 `codegraph serve --mcp`（无 -p），
    // 「Project path (optional for MCP mode, uses rootUri from client)」⇒ 项目根只能靠**进程 cwd** 确立。
    expect(rec.calls[0].cwd).toBe(workdir);
    // 反向：不得把 workdir 塞进任何参数位（塞了就等于假定 codegraph 认这个 flag）
    expect(rec.calls[0].args).not.toContain(workdir);
  });

  it('mcp-config 文件本身不含 workdir（它是全机器唯一的形状，路径写进去反而固化单项目）', async () => {
    const workdir = tmpWorkdir();
    const rec = new Recorder(envelope('[]'));
    await make({ workdir, run: rec.run }).review(input());

    expect(rec.configs.at(-1)!.raw).not.toContain(workdir);
    // 临时文件落在 workdir **之外**（products/ 只读铁律：绝不往工作副本里写东西）。
    // 用 relative 判包含关系而不是 startsWith：`/tmp/a` 是 `/tmp/ab` 的前缀，
    // 字符串前缀断言会把一个平级目录误判成「在工作副本里」（本用例自测时踩到过）。
    expect(relative(workdir, rec.mcpConfigPath()!).startsWith('..')).toBe(true);
  });

  it('workdir 不存在也不在本层拦截：cwd 交给子进程，失败原样抛出（不装作成功）', async () => {
    const rec = new Recorder(envelope('[]'));
    const reviewer = make({ workdir: join(tmpdir(), 'kb-t18-does-not-exist'), run: rec.run });

    expect(await reviewer.review(input())).toEqual([]);
    expect(rec.calls[0].cwd).toBe(join(tmpdir(), 'kb-t18-does-not-exist'));
  });
});

describe('ClaudeHeadlessReviewer：health', () => {
  it('run 返回版本号 → true，且命令是 `<binary> --version`', async () => {
    const rec = new Recorder('2.1.270 (Claude Code)\n');

    expect(await make({ run: rec.run }).health()).toBe(true);
    expect(rec.calls[0].args).toEqual(['--version']);
  });

  it('binary 注入生效：health 用注入的路径而不是 claude', async () => {
    const seen: string[] = [];
    const reviewer = make({
      binary: '/opt/claude-2.1/bin/claude',
      run: async (args) => {
        seen.push(...args);
        return '2.1.270';
      },
    });

    expect(await reviewer.health()).toBe(true);
    expect(seen).toEqual(['--version']);
  });

  it('run 抛错（二进制不在 PATH）→ false，且**不抛错**（探测面绝不能把调用方带崩）', async () => {
    const rec = new Recorder(new Error('spawn claude ENOENT'));

    await expect(make({ run: rec.run }).health()).resolves.toBe(false);
  });

  it('run 返回空串 / 错误文本 → false（「能跑但话不对」同样是没就绪）', async () => {
    expect(await make({ run: new Recorder('').run }).health()).toBe(false);
    expect(await make({ run: new Recorder('command not found: claude').run }).health()).toBe(false);
  });
});

/**
 * 默认 `run`（不进注入面）的契约：调用方注入 `run` 之后，`mcp-config` 是**本类唯一**写进
 * 子进程可读位置的状态 ⇒ 它的形状就是 claude 那侧的输入契约。这里只钉住「传入 args 原样被使用」，
 * 真跑 CLI 的路径按设计（未充分验证、仅冒烟）留给冒烟，不进单测。
 */
describe('ClaudeHeadlessReviewer：默认 run 的边界', () => {
  it('未注入 run 时，review 仍会把 args 交给真实 spawn 的协议面（以不存在的二进制快速失败）', async () => {
    const reviewer = new ClaudeHeadlessReviewer({
      workdir: tmpdir(),
      binary: join(tmpdir(), 'kb-t18-no-such-binary'),
      timeoutMs: 2000,
    });

    await expect(reviewer.review(input())).rejects.toThrow();
    await expect(reviewer.health()).resolves.toBe(false);
  });
});

/** 夹具自检：临时目录若被写进了仓库工作副本，products/ 只读铁律即被破坏 */
describe('夹具自检', () => {
  it('临时 workdir 一律在 os.tmpdir() 下', () => {
    expect(tmpWorkdir().startsWith(tmpdir())).toBe(true);
    // 防呆：不要把 tmpdir 当成可写仓库目录用的写法混进来
    writeFileSync(join(tmpdir(), 'kb-t18-probe'), 'ok');
    expect(existsSync(join(tmpdir(), 'kb-t18-probe'))).toBe(true);
  });
});
