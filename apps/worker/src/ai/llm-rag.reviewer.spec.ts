import { describe, expect, it, vi } from 'vitest';
import type { CommitImpact, DiffFile } from '@kb/shared';
import type { LlmChatRequest, LlmClient } from '@kb/llm-client';
import { LlmRagReviewer } from './llm-rag.reviewer';
import type { ContextSnippet, ReviewInput } from '@kb/shared';

/**
 * 用 fake LlmClient：这不是「断言 mock 被调用过」的自我确认——断言对象是**真正要发给模型的
 * prompt 文本**（本引擎的全部价值就在这段文本里：上下文封闭、模板固定、预算生效），
 * 以及**重试/降级/行号锚定**这些对外可见的行为。
 */

/** 记录每次请求并按规定脚本回话；两个 `sessionId` 是否相同是本文件的关键断言之一 */
class FakeLlm implements LlmClient {
  readonly calls: LlmChatRequest[] = [];
  constructor(private readonly replies: Array<string | Error>) {}

  async chat(req: LlmChatRequest): Promise<string> {
    this.calls.push(req);
    const reply = this.replies[Math.min(this.calls.length - 1, this.replies.length - 1)];
    if (reply instanceof Error) throw reply;
    return reply;
  }

  async *chatStream(): AsyncIterable<string> {
    yield '';
  }

  async health(): Promise<boolean> {
    return true;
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
  files: [
    {
      path: 'libStore/StorePicMgr.c',
      level: 'symbol',
      symbols: [
        { name: 'picStore_DISK', path: 'libStore/StorePicMgr.c', line: 513, kind: 'function', url: '/browse/x#L513' },
      ],
      callers: [
        { name: 'picStoreFromFile', path: 'libStore/StorePicMgr.c', line: 583, kind: 'function', url: '/browse/x#L583' },
      ],
    },
  ],
};

const finding = (over: Partial<{ path: string; line: number | null; severity: string; message: string }> = {}) => ({
  path: 'libStore/StorePicMgr.c',
  line: 513,
  severity: 'warn',
  message: '未校验容器可用性',
  ...over,
});

const input = (over: Partial<ReviewInput> = {}): ReviewInput => ({
  diff,
  impact,
  context: [{ path: 'libStore/StorePicMgr.c', line: 513, text: 'int picStore_DISK(char *picBuff,int picLen)' }],
  projectId: 7,
  ...over,
});

const make = (
  llm: LlmClient | null,
  over: {
    contextBudget?: number;
    diffBudget?: number;
    outputBudgetTokens?: number;
    requestTimeoutMs?: number;
    contextProvider?: (input: ReviewInput) => Promise<never | ContextSnippet[]>;
  } = {},
) =>
  new LlmRagReviewer({
    llm,
    contextBudget: over.contextBudget ?? 8192,
    diffBudget: over.diffBudget ?? 4096,
    outputBudgetTokens: over.outputBudgetTokens,
    requestTimeoutMs: over.requestTimeoutMs,
    // 缺省回放 input.context（= 引擎拿到的「检索结果」），只有显式传 provider 时才换行为
    contextProvider: over.contextProvider ?? (async (i: ReviewInput) => i.context),
  });

/**
 * 修复轮追加（I-1）：`contextProvider` 失败时，**不阻塞初审**与**信号可观测**必须同时成立。
 *
 * 简报只要求「CLI 调用失败一律返回 []」（不阻塞），但 `codegraph-source.ts` 承诺
 * 「格式漂移要可观测」。前者要求的 catch 很容易顺手把后者也吞掉——本组用例就是钉住
 * 「信号必须被发出」这条，且与「初审照常完成」同时断言。
 */
describe('LlmRagReviewer：contextProvider 失败（修复轮 I-1）', () => {
  const boom = async (): Promise<never> => {
    throw new Error('codegraph 输出无法解析（格式可能已漂移）：围栏内第 1 行缺少前缀');
  };

  it('contextProvider 抛错 → 记一条告警，且初审不阻塞（仍返回模型给的意见）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const llm = new FakeLlm([JSON.stringify([finding()])]);

      const findings = await make(llm, { contextProvider: boom }).review(input());

      expect(findings).toHaveLength(1);
      expect(llm.calls).toHaveLength(1);
      // 告警必须真的发出：含前缀与原始错误文本，好让运维能定位到「漂移」而不是「CLI 挂了」
      expect(warn).toHaveBeenCalledTimes(1);
      const message = warn.mock.calls[0].join(' ');
      expect(message).toContain('[ai]');
      expect(message).toContain('格式可能已漂移');
    } finally {
      warn.mockRestore();
    }
  });

  it('contextProvider 失败但正常返回空检索结果 → 不发告警（空结果不是故障）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const llm = new FakeLlm([JSON.stringify([finding()])]);

      await make(llm, { contextProvider: async () => [] }).review(input());

      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('LlmRagReviewer', () => {
  it('engine 为 llm-rag', () => {
    expect(make(new FakeLlm(['[]'])).engine).toBe('llm-rag');
  });

  it('prompt 只含给定上下文：system 约束「仅基于给定上下文」，user 含 diff 片段与模板字段说明', async () => {
    const llm = new FakeLlm(['[]']);

    await make(llm).review(input());

    const [call] = llm.calls;
    expect(call.system).toContain('仅基于给定上下文');
    expect(call.system).toContain('资深代码评审员');
    expect(call.system).toContain('[]');
    // diff 的产物进了 user：Index 头、@@ 头、具体变更行
    expect(call.user).toContain('Index: libStore/StorePicMgr.c');
    expect(call.user).toContain('@@ -513,2 +513,2 @@');
    expect(call.user).toContain('+if(GetPicAvailableContainer(captime) == -1)');
    // 影响面摘要：变更符号 → 调用方
    expect(call.user).toContain('picStore_DISK');
    expect(call.user).toContain('picStoreFromFile');
    // contextProvider 取回的源码片段（带定位头）
    expect(call.user).toContain('int picStore_DISK(char *picBuff,int picLen)');
    // 输出模板逐字
    expect(call.user).toContain('severity');
    expect(call.user).toContain('evidence');
    // 输出预算：缺省回退默认 2000（`KB_AI_OUTPUT_BUDGET_TOKENS` 可覆盖；适配层按 ~4× 放大成
    // 8000 下发；实测 3200 下 reasoning 长尾撞满致 content 空 → unavailable）
    expect(call.maxTokens).toBe(2000);
    // 请求超时：缺省回退默认 300s（`KB_AI_REQUEST_TIMEOUT_MS` 可覆盖；预算加宽后生成时长
    // 随之变长，120s 默认会被 8000-token 长尾撞满——实测 2026-09-28 重跑超时）
    expect(call.timeoutMs).toBe(300_000);
  });

  it('输出预算与超时可注入（ai-output-budget-env）：deps 值透传到 llm.chat 的 maxTokens/timeoutMs', async () => {
    const llm = new FakeLlm(['[]']);

    await make(llm, { outputBudgetTokens: 3000, requestTimeoutMs: 600_000 }).review(input());

    // 注入什么就下发什么（3000 → 适配层 ×4 = max_tokens 12000；透传语义不含放大，放大在适配层）
    expect(llm.calls[0].maxTokens).toBe(3000);
    expect(llm.calls[0].timeoutMs).toBe(600_000);
  });

  it('contextProvider 的片段优先于同文件整文件：只把 pickContext 选中的片段喂进 prompt', async () => {
    const llm = new FakeLlm(['[]']);
    const provider = async () => [
      { path: 'libStore/StorePicMgr.c', line: 513, text: 'AAAA' },
      { path: 'libStore/StorePicMgr.c', line: 700, text: 'BBBB' },
      { path: 'libStore/diskManager.c', line: 1, text: 'CCCC' },
    ];

    await make(llm, { contextProvider: provider }).review(input());

    // 全部装得下 → 三条都在
    expect(llm.calls[0].user).toContain('AAAA');
    expect(llm.calls[0].user).toContain('BBBB');
    expect(llm.calls[0].user).toContain('CCCC');
  });

  it('正常返回 2 条 Finding → 原样通过（字段逐字保留）', async () => {
    const llm = new FakeLlm([
      JSON.stringify([finding(), finding({ line: 600, severity: 'info', message: '补了 fclose' })]),
    ]);

    const findings = await make(llm).review(input());

    expect(findings).toEqual([
      { path: 'libStore/StorePicMgr.c', line: 513, severity: 'warn', message: '未校验容器可用性' },
      { path: 'libStore/StorePicMgr.c', line: 600, severity: 'info', message: '补了 fclose' },
    ]);
    expect(llm.calls).toHaveLength(1);
  });

  it(`返回 '[]' → 返回 []，不重试（"找不到问题"是合法答案）`, async () => {
    const llm = new FakeLlm(['[]', JSON.stringify([finding()])]);

    const findings = await make(llm).review(input());

    expect(findings).toEqual([]);
    expect(llm.calls).toHaveLength(1);
  });

  it(`返回 '[]' 且带寒暄 → 同样不重试`, async () => {
    const llm = new FakeLlm(['经检查，本次变更未见明显问题。\n[]']);

    expect(await make(llm).review(input())).toEqual([]);
    expect(llm.calls).toHaveLength(1);
  });

  it('第一次返回非 JSON、第二次合法 → 重试 1 次后成功，且与首次【同一 sessionId】', async () => {
    const llm = new FakeLlm(['这次提交我看不出问题。', JSON.stringify([finding()])]);

    const findings = await make(llm).review(input());

    expect(findings).toEqual([{ path: 'libStore/StorePicMgr.c', line: 513, severity: 'warn', message: '未校验容器可用性' }]);
    expect(llm.calls).toHaveLength(2);
    expect(llm.calls[0].sessionId).toBeTruthy();
    // T11 口径：sessionId 不会隐式复用，必须显式传同一个值
    expect(llm.calls[1].sessionId).toBe(llm.calls[0].sessionId);
  });

  it('第一次返回空 content（chat 抛错）→ 同样重试一次', async () => {
    const llm = new FakeLlm([new Error('LLM 未产出 content（reasoning 可能占满预算）'), JSON.stringify([finding()])]);

    expect(await make(llm).review(input())).toHaveLength(1);
    expect(llm.calls).toHaveLength(2);
  });

  it('两次都失败 → 抛错（由 T19 落到 ai_state=unavailable）', async () => {
    const llm = new FakeLlm(['还是不给你 JSON。']);

    await expect(make(llm).review(input())).rejects.toThrow();
    expect(llm.calls).toHaveLength(2);
  });

  it('第一次合法但全是非法项（等于解析不出任何 Finding）→ 重试一次', async () => {
    const llm = new FakeLlm([JSON.stringify([finding({ severity: 'fatal' })]), JSON.stringify([finding()])]);

    const findings = await make(llm).review(input());

    expect(findings).toHaveLength(1);
    expect(llm.calls).toHaveLength(2);
  });

  it('line 越界（不在该文件变更行区间内）→ 该项 line 被置 null', async () => {
    const llm = new FakeLlm([
      JSON.stringify([
        finding({ line: 1 }), // 513 与 600 之外
        finding({ line: 999 }),
        finding({ line: 514 }), // 落在 513..514 内（hunk2 覆盖 513-514）
        finding({ line: 600 }), // 恰好落在第二个 hunk 的起行
      ]),
    ]);

    const findings = await make(llm).review(input());

    expect(findings.map((f) => f.line)).toEqual([null, null, 514, 600]);
    // message 不受影响：置 null 只是去锚点，不是丢意见
    expect(findings).toHaveLength(4);
  });

  it('path 不在本次变更文件里 → line 一并置 null（不锚到别处）', async () => {
    const llm = new FakeLlm([JSON.stringify([finding({ path: 'libStore/diskManager.c', line: 12 })])]);

    const findings = await make(llm).review(input());

    expect(findings).toEqual([{ path: 'libStore/diskManager.c', line: null, severity: 'warn', message: '未校验容器可用性' }]);
  });

  it('纯删除 hunk 覆盖的行不算是变更行（changedRanges 口径）', async () => {
    const deletionOnly: DiffFile[] = [
      {
        path: 'a.c',
        additions: 0,
        deletions: 2,
        hunks: [{ oldStart: 10, oldLines: 2, newStart: 10, newLines: 0, lines: [{ t: '-', s: 'x;' }, { t: '-', s: 'y;' }] }],
      },
    ];
    const llm = new FakeLlm([JSON.stringify([finding({ path: 'a.c', line: 10 })])]);

    const findings = await make(llm).review(input({ diff: deletionOnly }));

    expect(findings[0].line).toBeNull();
  });

  it('diff 超预算 → user prompt 里含「已截断」', async () => {
    const llm = new FakeLlm(['[]']);

    await make(llm, { diffBudget: 60 }).review(input());

    expect(llm.calls[0].user).toContain('已截断');
  });

  it('contextProvider 抛错 → 上下文降级为空，初审照常进行', async () => {
    const llm = new FakeLlm([JSON.stringify([finding()])]);
    const boom = async (): Promise<never> => {
      throw new Error('codegraph 挂了');
    };

    const findings = await make(llm, { contextProvider: boom }).review(input());

    expect(findings).toHaveLength(1);
    // 上下文段不可为空串占位：没取到就不出现源码片段，但 diff 与影响面仍在
    expect(llm.calls[0].user).toContain('Index: libStore/StorePicMgr.c');
  });

  // ⚠ 以下三条考验的是 **`parseFindings` 的失败路径**（这些 raw 在解析层就抛错，
  // 根本到不了 reviewer 的 `emptyArrayAnswer` 判据那行），**不是** reviewer 判据的反例。
  // 曾把它们当成 I-2 的反例是错的：注入裸正则后这三条**全绿**。有效的反例见下一条。
  it('坏输出（围栏内为空）→ 两次都坏则抛错（考验 parseFindings，非本层判据）', async () => {
    const llm = new FakeLlm(['```json\n```']);

    await expect(make(llm).review(input())).rejects.toThrow();
    expect(llm.calls).toHaveLength(2);
  });

  it('坏输出（对象包数组，解析层直接抛错）→ 两次都坏则抛错（考验 parseFindings，非本层判据）', async () => {
    const llm = new FakeLlm(['{"findings":[]}']);

    await expect(make(llm).review(input())).rejects.toThrow();
    expect(llm.calls).toHaveLength(2);
  });

  it('坏输出（带寒暄的围栏内为空）→ 两次都坏则抛错（考验 parseFindings，非本层判据）', async () => {
    const llm = new FakeLlm(['我不太确定。\n```json\n```']);

    await expect(make(llm).review(input())).rejects.toThrow();
    expect(llm.calls).toHaveLength(2);
  });

  it('【I-2 真反例】数组内某项的 findings 为空数组（[{"findings":[]}]）→ 必须重试，不得当成「看过了没问题」', async () => {
    // 有效反例的两个必要条件（缺一不可，实测得出）：
    //   ① 能通过 `parseFindings`——否则在解析层就抛错，到不了 `emptyArrayAnswer` 判据那行；
    //   ② 裸正则 `/\[\s*\]/` 命中，而解析层判 `emptyArrayAnswer === false`。
    // 本 raw 同时满足：它解析成功（该项因缺 path/message 记入 dropped=1），
    // 裸正则在文本里的 `[]` 上命中为 true，而解析层判 false。
    // ⇒ 判据若留在上层用裸正则，这里会被误判成「模型明确回了空数组」：**不重试**、
    //   直接返回 `[]` ⇒ 用户看到「AI 看过了，没问题」，而实际是模型输出坏了（静默降级）。
    const llm = new FakeLlm(['[{"findings":[]}]']);

    await expect(make(llm).review(input())).rejects.toThrow();
    expect(llm.calls).toHaveLength(2);
  });

  it('llm=null → review() 抛「未配置 LLM 端点」；health() === false', async () => {
    const reviewer = make(null);

    await expect(reviewer.review(input())).rejects.toThrow('未配置 LLM 端点');
    expect(await reviewer.health()).toBe(false);
  });

  it('health() 透传 llm.health() 的布尔值', async () => {
    class Unhealthy extends FakeLlm {
      override async health(): Promise<boolean> {
        return false;
      }
    }
    expect(await make(new FakeLlm(['[]'])).health()).toBe(true);
    expect(await make(new Unhealthy(['[]'])).health()).toBe(false);
  });
});
