import { describe, expect, it, vi } from 'vitest';
import { createLlmClient, newSessionId, type LlmChatRequest, type LlmClient } from './client';

/**
 * 本文件把设计 §5.1 的**实测事实**逐条钉成用例（这些不是「顺手加的覆盖」，而是踩过的坑）：
 * - 端点根 = `{baseUrl}/v1`，`baseUrl` 存的是**不带 /v1 的原始根**；
 * - 每个请求必须带 `x-opencode-session: <UUID>`，否则 400 `MissingSessionID`；
 * - 调用方预算按 ~4× 放大后下发，且 max_tokens 默认不低于 1024（推理模型先烧 reasoning）；
 * - `deepseek-v4.1-flash` 的 `reasoning_content` 只许丢、只把 `content` 当答案。
 */
const BASE = 'https://llm.example.com';
const API_KEY = 'sk-abcdef1234567890';
const MODEL = 'deepseek-v4.1-flash';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Captured {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

/** 注入式 fetch：记录每次调用的 URL/头/体，行为由 handler 决定 */
function fakeFetch(handler: (call: Captured) => Response | Promise<Response>) {
  const calls: Captured[] = [];
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const call: Captured = { url: String(input), init, body };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

/** 请求头按小写键读（头名大小写不敏感，用例不该被实现的大小写选择判红） */
function headerOf(call: Captured, name: string): string | undefined {
  const headers = (call.init.headers ?? {}) as Record<string, string>;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

const jsonResponse = (payload: unknown, status = 200): Response =>
  new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** 非流式对话响应：content 与 reasoning_content 分开给，便于断言「只取 content」 */
const chatResponse = (content: string | null, reasoning?: string): Response =>
  jsonResponse({ choices: [{ message: { role: 'assistant', content, ...(reasoning === undefined ? {} : { reasoning_content: reasoning }) } }] });

const sseResponse = (chunks: string[], status = 200): Response => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'content-type': 'text/event-stream' } });
};

/** 建客户端 + 拿到它发出的请求记录 */
function makeClient(
  handler: (call: Captured) => Response | Promise<Response>,
  over: Partial<Parameters<typeof createLlmClient>[0]> = {},
): { llm: LlmClient; calls: Captured[] } {
  const { fetchImpl, calls } = fakeFetch(handler);
  return { llm: createLlmClient({ baseUrl: BASE, apiKey: API_KEY, model: MODEL, fetchImpl, ...over }), calls };
}

const okClient = (content = '答', reasoning = '想'): { llm: LlmClient; calls: Captured[] } =>
  makeClient(() => chatResponse(content, reasoning));

describe('createLlmClient：请求形态（URL / 头 / 预算）', () => {
  it('URL 是 {base}/v1/chat/completions，且尾斜杠被剥', async () => {
    const plain = okClient();
    await plain.llm.chat({ user: 'hi' });
    expect(plain.calls[0].url).toBe(`${BASE}/v1/chat/completions`);

    // 配置里带尾斜杠（人手工填的常见形态）→ 不得拼出 `//v1`
    const slashed = makeClient(() => chatResponse('答'), { baseUrl: `${BASE}/` });
    await slashed.llm.chat({ user: 'hi' });
    expect(slashed.calls[0].url).toBe(`${BASE}/v1/chat/completions`);
  });

  it('请求头必须含 x-opencode-session 且是合法 UUID（实测的 400 MissingSessionID 防线）', async () => {
    const { llm, calls } = okClient();

    await llm.chat({ user: 'hi' });

    expect(headerOf(calls[0], 'content-type')).toBe('application/json');
    expect(headerOf(calls[0], 'authorization')).toBe(`Bearer ${API_KEY}`);
    const session = headerOf(calls[0], 'x-opencode-session');
    expect(session).toMatch(UUID_RE);
    // 同一 UUID 由 newSessionId() 产出（T17 初审/Q&A 显式传它做会话粘性）
    expect(newSessionId()).toMatch(UUID_RE);
  });

  it('请求体：model 透传、user 必发、system 可选、非流式 stream:false', async () => {
    const { llm, calls } = okClient();

    await llm.chat({ user: '给我一句话' });
    await llm.chat({ system: '你是摘要助手', user: '给我一句话' });

    expect(calls[0].body.model).toBe(MODEL);
    expect(calls[0].body.messages).toEqual([{ role: 'user', content: '给我一句话' }]);
    expect(calls[0].body.stream).toBe(false);
    // system 缺省时不得塞空 system 消息（部分兼容实现在空 system 上行为不一致）
    expect(calls[1].body.messages).toEqual([
      { role: 'system', content: '你是摘要助手' },
      { role: 'user', content: '给我一句话' },
    ]);
  });

  it('max_tokens 预算放大：传入 maxTokens:300 → 下发 1200', async () => {
    const { llm, calls } = okClient();

    await llm.chat({ user: 'hi', maxTokens: 300 });

    expect(calls[0].body.max_tokens).toBe(1200); // 300 × LLM_BUDGET_MULTIPLIER(4)
    expect(calls[0].body.max_tokens as number).toBeGreaterThanOrEqual(1024);
  });

  it('未传 maxTokens → 下发 1024（LLM_DEFAULT_MAX_TOKENS，不得低于）', async () => {
    const { llm, calls } = okClient();

    await llm.chat({ user: 'hi' });

    expect(calls[0].body.max_tokens).toBe(1024);
  });

  it('预算小到放大后仍不足 1024 → 抬到 1024（推理模型的 reasoning 会吃满小预算）', async () => {
    const { llm, calls } = okClient();

    await llm.chat({ user: 'hi', maxTokens: 64 }); // 64 × 4 = 256 < 1024

    expect(calls[0].body.max_tokens).toBe(1024);
  });
});

describe('createLlmClient：非流式响应与错误语义', () => {
  it('非流式响应：reasoning_content 被忽略，返回 content', async () => {
    const { llm } = makeClient(() => chatResponse('答案', '思考很长很长，先烧掉几千 token'));

    const out = await llm.chat({ user: 'hi' });

    expect(out).toBe('答案');
    expect(out).not.toContain('思考');
  });

  it('content 为空 → 抛错且消息提示 reasoning 可能占满预算', async () => {
    const nulled = makeClient(() => chatResponse(null, 'reasoning 占满了预算'));
    await expect(nulled.llm.chat({ user: 'hi' })).rejects.toThrow('LLM 未产出 content（reasoning 可能占满预算）');

    // 空串与 null 同语义：上层拿到 '' 会静默显示成「没有摘要」
    const empty = makeClient(() => chatResponse('', 'reasoning 占满了预算'));
    await expect(empty.llm.chat({ user: 'hi' })).rejects.toThrow(/未产出 content/);
  });

  it('sessionId 复用：两次 chat 传同一 sessionId → 两次请求头一致；不传 → 两次请求头不同', async () => {
    const { llm, calls } = okClient();

    await llm.chat({ user: 'a', sessionId: 'sess-1' });
    await llm.chat({ user: 'b', sessionId: 'sess-1' });
    expect(headerOf(calls[0], 'x-opencode-session')).toBe('sess-1');
    expect(headerOf(calls[1], 'x-opencode-session')).toBe('sess-1');

    await llm.chat({ user: 'c' });
    await llm.chat({ user: 'd' });
    const first = headerOf(calls[2], 'x-opencode-session');
    const second = headerOf(calls[3], 'x-opencode-session');
    expect(first).toMatch(UUID_RE);
    expect(second).toMatch(UUID_RE);
    expect(first).not.toBe(second);
  });

  it('HTTP 400 → 抛错，消息含状态码；响应体里的 sk- 被掩码', async () => {
    const { llm } = makeClient(() =>
      jsonResponse({ error: { message: `invalid api key ${API_KEY}`, type: 'invalid_request_error' } }, 400),
    );

    const err = await llm.chat({ user: 'hi' }).catch((e: unknown) => e as Error);

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('400');
    // 响应体可能把 key 回显出来：进错误消息/日志前必须掩码
    expect(err.message).not.toContain(API_KEY);
    expect(err.message).toContain('sk-***');
  });

  it('HTTP 错误只截取响应体前 200 字（网关可能回整页 HTML）', async () => {
    const { llm } = makeClient(() => jsonResponse('y'.repeat(1000), 502));

    const err = await llm.chat({ user: 'hi' }).catch((e: unknown) => e as Error);

    expect(err.message).toContain('502');
    expect(err.message.length).toBeLessThan(400);
  });

  it('超时：fetchImpl 永不 resolve → 抛超时错', async () => {
    const { llm } = makeClient(
      (_call) =>
        new Promise<Response>(() => {
          // 永不 settle：适配层必须靠自己的 deadline 收口，不能指望服务端
        }),
    );

    await expect(llm.chat({ user: 'hi', timeoutMs: 10 })).rejects.toThrow(/超时/);
  });
});

describe('createLlmClient：deadline 必须覆盖 body 消费阶段（T11 审查 I-1）', () => {
  /**
   * 响应头**已经**返回（`fetchImpl` resolve 了），但 body 永不产出——网关/推理端点
   * 「发完头就卡住」是常见故障形态。这类挂起**不是**响应头阶段的超时能兜住的：
   * 若 deadline 在拿到头时就被撤掉，`chat` 会永久挂起，进而把整个 notify 批次挂死。
   */
  const headersOnly = (): Response => {
    const stream = new ReadableStream<Uint8Array>({
      start() {
        // 故意不 enqueue、不 close：模拟「头到了、数据永远不来」
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
  };

  it('chat：响应头已到但 json() 永不 resolve → 在 deadline 内抛超时错，而不是永久挂起', async () => {
    const { llm } = makeClient(() => headersOnly());

    // 用例自带 5s 上限：实现若把 deadline 停在响应头阶段，这里会「测试超时」而不是抛超时错
    await expect(llm.chat({ user: 'hi', timeoutMs: 10 })).rejects.toThrow(/超时/);
  }, 5_000);

  it('chatStream：响应头已到但读流永不产出 → 在 deadline 内抛超时错，而不是永久挂起', async () => {
    const { llm } = makeClient(() => headersOnly());

    const drain = async (): Promise<void> => {
      for await (const piece of llm.chatStream({ user: 'hi', timeoutMs: 10 })) void piece;
    };

    await expect(drain()).rejects.toThrow(/超时/);
  }, 5_000);
});

describe('createLlmClient：流式（chatStream）', () => {
  it('chatStream：SSE 多行 → 依次产出 content 增量，reasoning 增量不产出', async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"想一"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"想二"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
      // 拆包：一行 SSE 可能被切成两个网络分片
      'data: {"choices":[{"delta":{"content":"',
      '好"}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    const { llm, calls } = makeClient(() => sseResponse(chunks));

    const out: string[] = [];
    for await (const piece of llm.chatStream({ user: 'hi' })) out.push(piece);

    expect(out).toEqual(['你', '好']);
    expect(out.join('')).not.toContain('想');
    expect(calls[0].body.stream).toBe(true);
    expect(calls[0].url).toBe(`${BASE}/v1/chat/completions`);
    expect(headerOf(calls[0], 'x-opencode-session')).toMatch(UUID_RE);
  });
});

describe('createLlmClient：health', () => {
  it('health：/v1/models 返回 200 → true；500 → false（不抛错）', async () => {
    const ok = makeClient(() => jsonResponse({ data: [] }));
    await expect(ok.llm.health()).resolves.toBe(true);
    expect(ok.calls[0].url).toBe(`${BASE}/v1/models`);
    expect(headerOf(ok.calls[0], 'authorization')).toBe(`Bearer ${API_KEY}`);
    expect(headerOf(ok.calls[0], 'x-opencode-session')).toMatch(UUID_RE);

    const bad = makeClient(() => jsonResponse({ error: 'boom' }, 500));
    await expect(bad.llm.health()).resolves.toBe(false);

    // 网络不可达同样是「不健康」而不是抛错：调用方（T18 健康检查）只想要一个布尔
    const broken = makeClient(() => Promise.reject(new Error('ECONNREFUSED')));
    await expect(broken.llm.health()).resolves.toBe(false);
  });
});

// —— platform-logging：通信元数据日志（元数据级；prompt/响应正文一律不落） ——
describe('createLlmClient：通信元数据日志（platform-logging）', () => {
  it('chat 成功 → 一条完成日志：model/max_tokens 下发值/session 前 8 位/状态/usage/截断信号，行首时间戳与 @kb/shared logger 同款', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { llm } = makeClient(() =>
        jsonResponse({
          choices: [{ message: { role: 'assistant', content: '答' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 3210, completion_tokens: 7938, total_tokens: 11148 },
        }),
      );

      const out = await llm.chat({ user: 'hi', maxTokens: 2000, sessionId: 'a1b2c3d4-0000-0000-0000-000000000000' });

      expect(out).toBe('答');
      expect(log).toHaveBeenCalledTimes(1);
      const line = String(log.mock.calls[0][0]);
      // 行格式与 shared logger 逐字同款（llm-client 不依赖 shared，两边 spec 断言互钉）
      expect(line).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[llm\] /);
      expect(line).toContain('chat 完成：');
      expect(line).toContain(`model=${MODEL}`);
      expect(line).toContain('max_tokens=8000'); // 记下发值（2000 × 4），不是调用方预算
      expect(line).toContain('session=a1b2c3d4'); // sessionId 前 8 位
      expect(line).toContain('耗时=');
      expect(line).toContain('状态=200');
      expect(line).toContain('usage=3210/7938/11148');
      expect(line).toContain('截断=true'); // finish_reason=length：输出被 max_tokens 切断的直接信号
      expect(line).not.toContain('答'); // 元数据级：不落响应正文
    } finally {
      log.mockRestore();
    }
  });

  it('usage/finish_reason 缺省 → 完成日志记 -/-/- 与 截断=false（旧端点不回 usage 也能对齐读）', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { llm } = okClient();

      await llm.chat({ user: 'hi' });

      const line = String(log.mock.calls[0][0]);
      expect(line).toContain('usage=-/-/-');
      expect(line).toContain('截断=false');
    } finally {
      log.mockRestore();
    }
  });

  it('chat 失败（HTTP 400 回显 key）→ 一条失败日志：sk- 已掩码、不含响应全文', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { llm } = makeClient(() => jsonResponse({ error: { message: `invalid api key ${API_KEY}` } }, 400));

      await llm.chat({ user: 'hi' }).catch(() => undefined);

      expect(error).toHaveBeenCalledTimes(1);
      const line = String(error.mock.calls[0][0]);
      expect(line).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[llm\] chat 失败：/);
      expect(line).toContain('400');
      expect(line).not.toContain(API_KEY);
      expect(line).toContain('sk-***');
    } finally {
      error.mockRestore();
    }
  });

  it('chat 失败（content 空，reasoning 占满预算）→ 失败日志含该信号（预算截断问题的直接线索）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { llm } = makeClient(() => chatResponse(null, 'reasoning 占满了预算'));

      await llm.chat({ user: 'hi' }).catch(() => undefined);

      const line = String(error.mock.calls[0][0]);
      expect(line).toContain('chat 失败');
      expect(line).toContain('未产出 content');
    } finally {
      error.mockRestore();
    }
  });

  it('chatStream 正常走完 → 完成日志含增量段数与耗时；health 探活不打常规日志', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { llm } = makeClient(() =>
        sseResponse(['data: {"choices":[{"delta":{"content":"你"}}]}\n\n', 'data: [DONE]\n\n']),
      );

      const out: string[] = [];
      for await (const piece of llm.chatStream({ user: 'hi' })) out.push(piece);

      expect(out).toEqual(['你']);
      const line = String(log.mock.calls[0][0]);
      expect(line).toContain('chatStream 完成：');
      expect(line).toContain('增量=1 段');
      expect(line).toContain('耗时=');

      // health 探活高频，打常规日志会刷屏；失败的可观测性由上层降级/告警路径承担（delta spec 场景）
      log.mockClear();
      await llm.health();
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

// 类型层面的契约：Produces 里声明的形状必须能被消费方直接照抄（T17 初审 / T18 健康检查复用）
const _chat: (llm: LlmClient, req: LlmChatRequest) => Promise<string> = (llm, req) => llm.chat(req);
void _chat;
