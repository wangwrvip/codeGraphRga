import { randomUUID } from 'node:crypto';
import { LLM_BUDGET_MULTIPLIER, LLM_DEFAULT_MAX_TOKENS, LLM_REQUEST_TIMEOUT_MS } from '@kb/shared';
import { parseSseChunk } from './sse';

/**
 * 实测事实：OpenAI 兼容端点**每个请求都必须带这个头**，否则 400 `MissingSessionID`。
 * 它不是可选的追踪字段——缺了就直接调不通（设计 §5.1）。
 */
export const X_OPENCODE_SESSION = 'x-opencode-session';

/** 根路径下的会话 id：同一问答/同一次初审共用一个（见 `LlmChatRequest.sessionId`） */
export function newSessionId(): string {
  return randomUUID();
}

export interface LlmChatRequest {
  system?: string;
  user: string;
  /** 调用方给定的「输出预算」（期望的答案长度）。适配层会按 LLM_BUDGET_MULTIPLIER(~4×) 放大成 max_tokens 下发 */
  maxTokens?: number;
  timeoutMs?: number;
  /**
   * 同一问答/同一次初审共用一个会话 id；省略则自动生成并按 baseUrl+model 复用
   *
   * 实现口径（与用例 7 一致）：显式传入 → 逐字使用；省略 → **每次调用新生成**一个 UUID
   * （一次调用即一次会话，不做跨调用粘性）。需要「同一会话」语义的调用方
   * （T17 的初审/Q&A 多轮）必须显式传入同一个值。
   */
  sessionId?: string;
}

export interface LlmClient {
  /** 非流式对话：**只回 `content`**，`reasoning_content` 一律丢弃 */
  chat(req: LlmChatRequest): Promise<string>;
  /** 流式对话：**只产出 `content` 增量**，`reasoning_content` 增量丢弃，`data: [DONE]` 结束 */
  chatStream(req: LlmChatRequest): AsyncIterable<string>;
  /** 探活：`GET {baseUrl}/v1/models` 2xx → true，其余一律 false（**不抛错**） */
  health(): Promise<boolean>;
}

export interface LlmClientConfig {
  /** OpenAI 兼容的**原始根**（不带 `/v1`）；`/v1` 由本适配层拼接 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 客户端级默认「输出预算」（来自平台配置 KB_LLM_MAX_TOKENS）；请求级 `maxTokens` 优先 */
  maxTokens?: number;
  fetchImpl?: typeof fetch;
  /** 注入时钟（超时信息里的已等待时长）；缺省 Date.now */
  now?: () => number;
}

/** OpenAI 兼容的非流式响应（只声明真正读到的字段） */
interface ChatCompletion {
  choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
}

/** 响应体进错误信息前的截断长度：网关可能回一整页 HTML，不能整段落进日志 */
const ERROR_EXCERPT_CHARS = 200;

/** key 回显掩码：响应体可能把 Authorization 里的 key 原样吐回来，落日志前必须掩掉 */
const API_KEY_PATTERN = /sk-[A-Za-z0-9._-]+/g;

function maskSecrets(text: string): string {
  return text.replace(API_KEY_PATTERN, 'sk-***');
}

/** 非 2xx → 带状态码与响应体片段的错误（key 已掩码） */
async function httpError(res: Response): Promise<Error> {
  let excerpt = '';
  try {
    excerpt = maskSecrets((await res.text()).slice(0, ERROR_EXCERPT_CHARS));
  } catch {
    excerpt = '<响应体不可读>';
  }
  const status = res.statusText ? `${res.status} ${res.statusText}` : `${res.status}`;
  return new Error(`LLM 请求失败：HTTP ${status}，响应体：${excerpt}`);
}

/**
 * OpenAI 兼容适配层（设计 §5.1 的实测约束固化在这里，T17 初审 / T18 健康检查复用）。
 *
 * 三条纪律：
 * 1. **`x-opencode-session` 必发**（缺 → 400 MissingSessionID）；
 * 2. **`reasoning_content` 永不当答案**（推理模型会先烧掉一大段思考）；
 * 3. **超时自带**（`AbortController` + deadline），不依赖服务端或调用方兜底。
 */
export function createLlmClient(cfg: LlmClientConfig): LlmClient {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const now = cfg.now ?? Date.now;
  const defaultMaxTokens = cfg.maxTokens;

  /** 下发预算：调用方给的是「期望输出长度」，按 ~4× 放大喂给推理模型；不给则取默认值 */
  function resolveMaxTokens(req: LlmChatRequest): number {
    const budget = req.maxTokens ?? defaultMaxTokens;
    if (budget === undefined || !Number.isFinite(budget) || budget <= 0) return LLM_DEFAULT_MAX_TOKENS;
    return Math.max(LLM_DEFAULT_MAX_TOKENS, Math.round(budget * LLM_BUDGET_MULTIPLIER));
  }

  function headers(sessionId?: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
      [X_OPENCODE_SESSION]: sessionId ?? newSessionId(),
    };
  }

  /** 统一发一次请求：自带 deadline，超时抛错（错误信息含已等待时长） */
  async function call(
    path: string,
    init: { method: 'GET' | 'POST'; body?: Record<string, unknown>; sessionId?: string; timeoutMs?: number },
  ): Promise<Response> {
    const timeoutMs = init.timeoutMs ?? LLM_REQUEST_TIMEOUT_MS;
    const controller = new AbortController();
    const startedAt = now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`LLM 请求超时（${timeoutMs}ms，已等待 ${now() - startedAt}ms）`));
      }, timeoutMs);
    });

    const pending = fetchImpl(`${base}${path}`, {
      method: init.method,
      headers: headers(init.sessionId),
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: controller.signal,
    });
    // 超时后底层请求仍可能 reject（AbortError）：先挂一个空 handler，别让它变成 unhandled rejection
    pending.catch(() => {});

    try {
      return await Promise.race([pending, expired]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  function payload(req: LlmChatRequest, stream: boolean): Record<string, unknown> {
    return {
      model: cfg.model,
      // system 可选：未给时**不塞空 system 消息**（部分兼容实现对此行为不一致）
      messages: [
        ...(req.system ? [{ role: 'system', content: req.system }] : []),
        { role: 'user', content: req.user },
      ],
      max_tokens: resolveMaxTokens(req),
      stream,
    };
  }

  return {
    async chat(req: LlmChatRequest): Promise<string> {
      const res = await call('/v1/chat/completions', {
        method: 'POST',
        body: payload(req, false),
        sessionId: req.sessionId,
        timeoutMs: req.timeoutMs,
      });
      if (!res.ok) throw await httpError(res);

      const data = (await res.json()) as ChatCompletion;
      const content = data?.choices?.[0]?.message?.content;
      // 只认 content：reasoning_content 是思考过程，拿它当答案等于整段胡说
      const answer = typeof content === 'string' ? content : '';
      if (answer.trim() === '') throw new Error('LLM 未产出 content（reasoning 可能占满预算）');
      return answer;
    },

    async *chatStream(req: LlmChatRequest): AsyncIterable<string> {
      const res = await call('/v1/chat/completions', {
        method: 'POST',
        body: payload(req, true),
        sessionId: req.sessionId,
        timeoutMs: req.timeoutMs,
      });
      if (!res.ok) throw await httpError(res);
      if (!res.body) throw new Error(`LLM 流式响应没有正文（HTTP ${res.status}）`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let index: number;
          while ((index = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            const chunk = parseSseChunk(line);
            if (!chunk) continue;
            if (chunk.done) return; // data: [DONE]
            if (chunk.content !== undefined) yield chunk.content;
          }
        }
        // 尾行可能没有换行结尾
        const tail = parseSseChunk(buffer);
        if (tail?.content !== undefined) yield tail.content;
      } finally {
        await reader.cancel().catch(() => {});
      }
    },

    async health(): Promise<boolean> {
      try {
        return (await call('/v1/models', { method: 'GET' })).ok;
      } catch {
        return false; // 网络不可达/超时都是「不健康」，调用方只要一个布尔
      }
    },
  };
}
