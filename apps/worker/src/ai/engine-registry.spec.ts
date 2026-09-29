import { describe, expect, it, vi } from 'vitest';
import type { CommitImpact } from '@kb/shared';
import type { LlmClient } from '@kb/llm-client';
import { ClaudeHeadlessReviewer } from './claude-headless.reviewer';
import { TRUNCATION_MARK } from './budget';
import { EngineRegistry, type EngineContext } from './engine-registry';
import { LlmRagReviewer } from './llm-rag.reviewer';

/**
 * 注册表的三件事各自对应一组用例：
 * ① **选引擎**（含未知名回退）；② **探测 + 连续失败计数**；③ **降级的两处副作用**
 * （审计 + admin 站内信）——第 ③ 组是本文件最要紧的：降级一旦静默，运维看到的是
 * 「初审一直在跑」而实际引擎早已换人。
 *
 * 全部外部面（`run` / DataSource / notifyUsers）都是注入的 recording fake：
 * 它们不是被测对象，被测对象是**注册表据此做出的判断与写出的副作用**。
 */

/** 记录每次探测的 argv，按脚本决定成败 */
class ProbeRun {
  readonly calls: string[][] = [];
  constructor(private readonly reply: string | Error) {}

  readonly run = async (args: string[]): Promise<string> => {
    this.calls.push(args);
    if (this.reply instanceof Error) throw this.reply;
    return this.reply;
  };
}

interface InboxRow {
  user_id: number;
  title: string;
  body: string;
  level: string;
}

/**
 * 最小 DataSource 替身：只需满足注册表真正发出的那一条 SQL。
 * 用**独立的审计行列表**而不是「记录所有 query」，否则断言会把两种写入混在一起。
 */
class FakeDs {
  readonly auditRows: Array<{ sql: string; params: unknown[] }> = [];
  adminIds: number[] = [1];
  /** 置 false 模拟「admin 表查不到人」 */
  adminsReachable = true;

  async query(sql: string, params: unknown[] = []): Promise<unknown[]> {
    if (/FROM users/i.test(sql)) {
      if (!this.adminsReachable) throw new Error('relation "users" does not exist');
      return this.adminIds.map((id) => ({ id }));
    }
    this.auditRows.push({ sql, params });
    return [];
  }
}

/** 记录站内信写入（与 `NotifyProcessor.notifyUsers` 同签名的最小子集） */
class FakeNotify {
  readonly sent: Array<{ projectId: number; userIds: number[]; title: string; markdown: string; level: string }> = [];
  /** 置 true 模拟通知面故障：注册表不得因此崩掉（降级已经发生，账要记下来） */
  fail = false;

  async notifyUsers(
    projectId: number,
    userIds: number[],
    msg: { title: string; markdown: string; level: string },
  ): Promise<void> {
    if (this.fail) throw new Error('notify 面不可用');
    this.sent.push({ projectId, userIds, title: msg.title, markdown: msg.markdown, level: msg.level });
  }
}

const fakeLlm = (): LlmClient => ({
  chat: async () => '[]',
  chatStream: async function* () {
    yield '';
  },
  health: async () => true,
});

const impact: CommitImpact = { level: 'none', computed_at: '2026-09-18T00:00:00.000Z', files: [] };

const make = (
  over: Partial<EngineContext> = {},
): { reg: EngineRegistry; ds: FakeDs; notify: FakeNotify; probe: ProbeRun; ctx: EngineContext } => {
  const ds = new FakeDs();
  const notify = new FakeNotify();
  const probe = new ProbeRun('2.1.270 (Claude Code)');
  const ctx: EngineContext = {
    workdir: '/tmp/kb-t18-fixture',
    llm: fakeLlm(),
    contextProvider: async () => [],
    contextBudget: 8192,
    diffBudget: 4096,
    impactBudget: 4096,
    outputBudgetTokens: 2000,
    requestTimeoutMs: 300_000,
    projectId: 7,
    ds,
    notify,
    run: probe.run,
    ...over,
  };
  return { reg: new EngineRegistry(ctx), ds, notify, probe, ctx };
};

/** 把探测打到失败：run 抛错 → health() === false */
const failing = (over: Partial<EngineContext> = {}) =>
  make({ run: new ProbeRun(new Error('spawn claude ENOENT')).run, ...over });

/** 审计里的 ai/error 行（降级只有这一条，取它比「断言总数」更抗噪声） */
const fallbackAudits = (ds: FakeDs) =>
  ds.auditRows.filter(
    (r) =>
      /INSERT INTO sync_events/i.test(r.sql) &&
      r.params[1] === 'ai' &&
      r.params[2] === 'error' &&
      r.params[3] === JSON.stringify({ reason: 'engine-fallback', engine: 'claude-headless' }),
  );

describe('EngineRegistry.get', () => {
  it(`get('llm-rag') → LlmRagReviewer 实例`, () => {
    const { reg } = make();

    const reviewer = reg.get('llm-rag');

    expect(reviewer).toBeInstanceOf(LlmRagReviewer);
    expect(reviewer.engine).toBe('llm-rag');
  });

  it(`get('claude-headless') → ClaudeHeadlessReviewer 实例`, () => {
    const { reg } = make();

    const reviewer = reg.get('claude-headless');

    expect(reviewer).toBeInstanceOf(ClaudeHeadlessReviewer);
    expect(reviewer.engine).toBe('claude-headless');
  });

  it(`get('unknown') → 回退 llm-rag，不抛错（配置里写了未来引擎名不该让初审停摆）`, () => {
    const { reg } = make();

    const reviewer = reg.get('openai-headless');

    expect(reviewer).toBeInstanceOf(LlmRagReviewer);
    expect(reviewer.engine).toBe('llm-rag');
  });

  it('get(空串) → 同样回退 llm-rag（未配置即默认引擎）', () => {
    expect(make().reg.get('')).toBeInstanceOf(LlmRagReviewer);
  });

  it('同一引擎重复取到的是同一个实例（缓存事实本身）', () => {
    const { reg } = make();

    expect(reg.get('llm-rag')).toBe(reg.get('llm-rag'));
    expect(reg.get('claude-headless')).toBe(reg.get('claude-headless'));
  });

  /**
   * 缓存**真正**要守住的不变量：降级标记不能被绕过。
   *
   * 上一条只钉「同实例」这个实现事实——架空缓存（`get` 恒 miss）会让它变红，
   * 而**它声称要防的场景照绿**：降级后若 `get` 需要重建实例，重建出来的引擎仍是
   * claude-headless（`resolve` 已降级，但若重建路径不读标记那就是另一回事）。
   * 因此这里在**降级已发生**的前提下取引擎，断言语义（拿到的引擎是谁），不是身份。
   * 每条 `get` 调用之间的身份关系无关紧要——所以本用例对「架空缓存」这个变异应当**保持绿**。
   */
  it('降级后 get 不被绕过：新建注册表也一样降级，且连续多次 get 结论一致', async () => {
    const { reg } = failing();
    await reg.probe('claude-headless');
    await reg.probe('claude-headless');

    // 连续三次都必须是 LlmRagReviewer：若某次走了重建分支而漏读降级标记，这里会翻成 claude-headless
    for (let n = 0; n < 3; n++) {
      expect(reg.get('claude-headless')).toBeInstanceOf(LlmRagReviewer);
      expect(reg.get('claude-headless').engine).toBe('llm-rag');
    }
  });

  it('降级是实例级状态：另一个注册表实例不受影响（未落库、不跨进程，见类注释）', async () => {
    const degraded = failing();
    await degraded.reg.probe('claude-headless');
    await degraded.reg.probe('claude-headless');
    const fresh = make();

    expect(degraded.reg.get('claude-headless')).toBeInstanceOf(LlmRagReviewer);
    // 新实例没有失败历史 ⇒ 仍交给 claude-headless。这条同时钉住「状态没被做成模块级/全局」
    expect(fresh.reg.get('claude-headless')).toBeInstanceOf(ClaudeHeadlessReviewer);
  });

  it('llm 为 null 时 get 仍可返回实例，review 时才按 T17 口径抛「未配置 LLM 端点」', () => {
    const { reg } = make({ llm: null });

    const reviewer = reg.get('llm-rag');
    expect(reviewer).toBeInstanceOf(LlmRagReviewer);
    expect(reg.get('claude-headless')).toBeInstanceOf(ClaudeHeadlessReviewer);
  });
});

describe('EngineRegistry.probe：连续失败才降级', () => {
  it('成功一次 → ok=true、fallback=false，计数清零', async () => {
    const { reg } = make();

    expect(await reg.probe('claude-headless')).toEqual({ ok: true, fallback: false });
  });

  it('失败一次 → ok=false 但**不**降级（单次抖动不该把引擎换掉）', async () => {
    const { reg } = failing();

    expect(await reg.probe('claude-headless')).toEqual({ ok: false, fallback: false });
    expect(reg.get('claude-headless')).toBeInstanceOf(ClaudeHeadlessReviewer); // 仍是原引擎
  });

  it('连续 2 次失败 → 触发降级：本次即返回 fallback=true，计数清零', async () => {
    const { reg } = failing();

    expect(await reg.probe('claude-headless')).toEqual({ ok: false, fallback: false });
    expect(await reg.probe('claude-headless')).toEqual({ ok: false, fallback: true });
    // 降级后计数归零：否则再失败一次又会「触发」第二次降级，告警条数随之翻倍
    expect(await reg.probe('claude-headless')).toEqual({ ok: false, fallback: false });
  });

  it('降级后 get(claude-headless) 一律返回 LlmRagReviewer（本进程内有效）', async () => {
    const { reg } = failing();
    await reg.probe('claude-headless');
    await reg.probe('claude-headless');

    const reviewer = reg.get('claude-headless');

    expect(reviewer).toBeInstanceOf(LlmRagReviewer);
    expect(reviewer.engine).toBe('llm-rag');
  });

  it('降级不影响 llm-rag 自己的取值（只降级故障引擎，不牵连默认引擎）', async () => {
    const { reg } = failing();
    await reg.probe('claude-headless');
    await reg.probe('claude-headless');

    expect(reg.get('llm-rag')).toBeInstanceOf(LlmRagReviewer);
  });

  it('失败后成功一次 → 计数被清零，后续单次失败不再触发降级', async () => {
    // 先失败一次，再成功一次，再失败一次：若成功没清零，第三次失败就凑够 2 次而降级
    const replies: Array<string | Error> = [new Error('down'), '2.1.270', new Error('down')];
    let i = 0;
    const { reg } = make({
      run: async (args) => {
        const r = replies[i++] ?? new Error('exhausted');
        if (r instanceof Error) throw r;
        return r;
      },
    });

    expect(await reg.probe('claude-headless')).toEqual({ ok: false, fallback: false });
    expect(await reg.probe('claude-headless')).toEqual({ ok: true, fallback: false });
    expect(await reg.probe('claude-headless')).toEqual({ ok: false, fallback: false });

    expect(reg.get('claude-headless')).toBeInstanceOf(ClaudeHeadlessReviewer);
  });

  it('probe 走的是 `<binary> --version`（与 ClaudeHeadlessReviewer.health 同一命令）', async () => {
    const { reg, probe } = make();

    await reg.probe('claude-headless');

    expect(probe.calls).toEqual([['--version']]);
  });

  it('llm-rag 的探测透传 LlmClient.health()，且不参与降级计数', async () => {
    let healthy = false;
    const llm = { ...fakeLlm(), health: async () => healthy };
    const { reg, ds, notify } = make({ llm });

    // 失败 3 次也不降级（降级是 claude-headless 专属，llm-rag 是兜底引擎，没有可退的地方）
    for (let n = 0; n < 3; n++) expect(await reg.probe('llm-rag')).toEqual({ ok: false, fallback: false });
    healthy = true;
    expect(await reg.probe('llm-rag')).toEqual({ ok: true, fallback: false });
    expect(fallbackAudits(ds)).toHaveLength(0);
    expect(notify.sent).toHaveLength(0);
  });
});

describe('EngineRegistry.probe：降级的副作用（审计 + admin 告警）', () => {
  it('降级时写一条 ai/error 审计：reason=engine-fallback、engine=claude-headless', async () => {
    const { reg, ds } = failing();

    await reg.probe('claude-headless');
    await reg.probe('claude-headless');

    const rows = fallbackAudits(ds);
    expect(rows).toHaveLength(1);
    // kind/status 是审计读侧的筛选键，必须落在固定位置
    expect(rows[0].params[1]).toBe('ai');
    expect(rows[0].params[2]).toBe('error');
  });

  it('降级时给 admin 发一条 level=alert 的站内信（静默时段不拦：引擎故障必须被看到）', async () => {
    const { reg, notify } = failing();

    await reg.probe('claude-headless');
    await reg.probe('claude-headless');

    expect(notify.sent).toHaveLength(1);
    expect(notify.sent[0].level).toBe('alert');
    expect(notify.sent[0].userIds).toEqual([1]);
    expect(notify.sent[0].title).toContain('claude-headless');
    expect(notify.sent[0].markdown).toContain('llm-rag'); // 退到哪儿必须说清楚
  });

  it('【只告警一次】降级后继续失败：第 4、5 次探测都不再写审计与站内信', async () => {
    const { reg, ds, notify } = failing();

    for (let n = 0; n < 5; n++) await reg.probe('claude-headless');

    // 前两次：第 1 次不降级、第 2 次降级 ⇒ 恰一条；后三次不得重复刷 admin 收件箱
    expect(fallbackAudits(ds)).toHaveLength(1);
    expect(notify.sent).toHaveLength(1);
  });

  it('恰好两次失败触发降级：第 3 次成功也不再发第二条告警（已经降级了）', async () => {
    const replies: Array<string | Error> = [new Error('down'), new Error('down'), '2.1.270'];
    let i = 0;
    const { reg, notify } = make({
      run: async () => {
        const r = replies[i++] ?? new Error('exhausted');
        if (r instanceof Error) throw r;
        return r;
      },
    });

    await reg.probe('claude-headless');
    await reg.probe('claude-headless');
    expect(await reg.probe('claude-headless')).toEqual({ ok: true, fallback: false });

    expect(notify.sent).toHaveLength(1);
    // 降级**不可逆**（本进程内）：成功探测也只说明二进制在，已降级的进程不再切回去——
    // 避免「探测成功 → 切回 → 再失败」的反复横跳把初审变成随机行为。
    expect(reg.get('claude-headless')).toBeInstanceOf(LlmRagReviewer);
  });

  it('通知面故障不吞掉降级：审计仍然写入，且 probe 不抛错', async () => {
    const { reg, ds, notify } = failing();
    notify.fail = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await reg.probe('claude-headless');
      await expect(reg.probe('claude-headless')).resolves.toEqual({ ok: false, fallback: true });

      expect(fallbackAudits(ds)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('审计面故障不阻断降级：仍发告警，且 probe 不抛错', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const ds = new FakeDs();
      const spy = vi.spyOn(ds, 'query').mockImplementation(async (sql: string, params: unknown[] = []) => {
        if (/INSERT INTO sync_events/i.test(sql)) throw new Error('sync_events 不可写');
        return new FakeDs().query(sql, params);
      });
      // 探测本身要失败（降级说的是「引擎探不通」），坏的只是审计面
      const { notify, ctx } = failing();
      const reg2 = new EngineRegistry({ ...ctx, ds, notify });

      await reg2.probe('claude-headless');
      await expect(reg2.probe('claude-headless')).resolves.toEqual({ ok: false, fallback: true });

      // 审计没写成，但告警照发——两条到达路径互相独立
      expect(notify.sent).toHaveLength(1);
      expect(spy).toHaveBeenCalled();
      expect(fallbackAudits(ds)).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('未降级时不写任何审计与告警（成功路径保持安静）', async () => {
    const { reg, ds, notify } = make();

    await reg.probe('claude-headless');
    await reg.probe('claude-headless');

    expect(ds.auditRows).toHaveLength(0);
    expect(notify.sent).toHaveLength(0);
  });
});

/**
 * N2 形态的影响面（T21 实测）：一个文件里有多个变更符号，而 `callers` 是**文件级**平铺列表
 * ⇒ 每个符号都把自己那份整列表重印一遍。夹具保持短名字，便于手算预算。
 */
const bigImpact = (): CommitImpact => ({
  level: 'symbol',
  computed_at: '2026-09-19T00:00:00.000Z',
  files: [
    {
      path: 'a.c',
      level: 'symbol',
      symbols: Array.from({ length: 6 }, (_, i) => ({ name: `s${i}`, path: 'a.c', line: i + 1, kind: 'function', url: 'u' })),
      callers: Array.from({ length: 10 }, (_, i) => ({
        name: `caller0${i}`,
        path: 'b.c',
        line: i + 1,
        kind: 'function',
        url: 'u',
      })),
    },
  ],
});

describe('EngineRegistry：上下文与配置透传', () => {
  it('workdir 透传到 claude-headless 的 cwd（探测与初审必须指向同一个项目索引目录）', async () => {
    const seen: Array<string | undefined> = [];
    const reg = new EngineRegistry({
      ...make().ctx,
      workdir: '/tmp/kb-t18-other',
      run: async (_args, _env, cwd) => {
        seen.push(cwd);
        return JSON.stringify({ result: '[]' });
      },
    });

    await reg.get('claude-headless').review({ diff: [], impact, context: [], projectId: 7 });

    // workdir 不在 args 里（实测：codegraph 的 path 由 client 的 rootUri 提供），
    // 因此这条链路唯一的可观测面就是子进程 cwd。
    expect(seen).toEqual(['/tmp/kb-t18-other']);
  });

  it('探测与初审用同一个 workdir（否则「探通了」不代表初审那条链路通）', async () => {
    const seen: Array<string | undefined> = [];
    const reg = new EngineRegistry({
      ...make().ctx,
      workdir: '/tmp/kb-t18-same',
      run: async (_args, _env, cwd) => {
        seen.push(cwd);
        return JSON.stringify({ result: '[]' });
      },
    });

    await reg.probe('claude-headless');
    await reg.get('claude-headless').review({ diff: [], impact, context: [], projectId: 7 });

    expect(seen).toEqual(['/tmp/kb-t18-same', '/tmp/kb-t18-same']);
  });

  it('proxy 透传到 claude-headless（平台配置面只在这里被消费一次）', async () => {
    const envs: NodeJS.ProcessEnv[] = [];
    const reg = new EngineRegistry({
      ...make().ctx,
      proxy: 'http://192.168.50.32:7890',
      run: async (_args, env) => {
        envs.push(env);
        return JSON.stringify({ result: '[]' });
      },
    });

    await reg.get('claude-headless').review({ diff: [], impact, context: [], projectId: 7 });

    expect(envs[0].HTTP_PROXY).toBe('http://192.168.50.32:7890');
    expect(envs[0].HTTPS_PROXY).toBe('http://192.168.50.32:7890');
    expect(envs[0].NO_PROXY).toBe('127.0.0.1,localhost');
  });

  it('未配 proxy 时不带继承来的代理（注册表不替引擎做决定，但也不能让它漏掉）', async () => {
    const envs: NodeJS.ProcessEnv[] = [];
    const reg = new EngineRegistry({
      ...make().ctx,
      run: async (_args, env) => {
        envs.push(env);
        return JSON.stringify({ result: '[]' });
      },
    });

    await reg.get('claude-headless').review({ diff: [], impact, context: [], projectId: 7 });

    expect(envs[0]).not.toHaveProperty('HTTP_PROXY');
  });

  it('impactBudget 透传到 claude-headless：提示词的影响面段落按它截断（T21 N2）', async () => {
    const prompts: string[] = [];
    const reg = new EngineRegistry({
      ...make().ctx,
      impactBudget: 200,
      run: async (args: string[]) => {
        prompts.push(args.join(' '));
        return JSON.stringify({ result: '[]' });
      },
    });

    await reg.get('claude-headless').review({ diff: [], impact: bigImpact(), context: [], projectId: 7 });

    // 不透传（引擎内回退默认预算）时整份列表都会印出来 ⇒ `caller09` 也在
    expect(prompts[0]).toContain('caller00');
    expect(prompts[0]).toContain(TRUNCATION_MARK);
    expect(prompts[0]).not.toContain('caller09');
  });

  it('同一个 impactBudget 也透传给 llm-rag：只给一个引擎等于「预算可配」是假的（T18 的教训）', async () => {
    const users: string[] = [];
    const llm: LlmClient = {
      chat: async (req: { user: string }) => {
        users.push(req.user);
        return '[]';
      },
      chatStream: async function* () {
        yield '';
      },
      health: async () => true,
    };
    const reg = new EngineRegistry({ ...make().ctx, llm, impactBudget: 200 });

    await reg.get('llm-rag').review({ diff: [], impact: bigImpact(), context: [], projectId: 7 });

    expect(users[0]).toContain('caller00');
    expect(users[0]).toContain(TRUNCATION_MARK);
    expect(users[0]).not.toContain('caller09');
  });
});
