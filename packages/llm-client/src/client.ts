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
 * 3. **deadline 覆盖整次调用，直到 body 读完**（不只是「拿到响应头」——对端发完头后卡住
 *    不吐数据是网关/推理端点的常见故障形态，只兜响应头会让 `chat` 永久挂起）。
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

  const endpoint = (path: string): string => `${base}${path}`;

  /**
   * 起表：`expired` 到点以超时错收口，并把底层请求一并 abort。
   * **调用方必须在整次调用（含 body 消费）结束后 `cleanup()`**——否则超时判定会被提前撤掉。
   */
  function startDeadline(timeoutMs: number): { signal: AbortSignal; expired: Promise<never>; cleanup: () => void } {
    const controller = new AbortController();
    const startedAt = now();
    let fail: ((e: Error) => void) | undefined;
    const expired = new Promise<never>((_, reject) => {
      fail = reject;
    });
    // 兜底：万一调用方在 race 之前就退出，也不要留下 unhandled rejection
    expired.catch(() => {});
    const timer = setTimeout(() => {
      // 先判定超时、再 abort：保证 race 拿到的是**超时错**，而不是竞态下的 AbortError
      fail?.(new Error(`LLM 请求超时（${timeoutMs}ms，已等待 ${now() - startedAt}ms）`));
      controller.abort();
    }, timeoutMs);
    return { signal: controller.signal, expired, cleanup: () => clearTimeout(timer) };
  }

  /** 让「可能挂住的一步」与 deadline 赛跑：超时时以超时错收口，而不是永久挂起 */
  function withExpiry<T>(expired: Promise<never>, step: () => Promise<T>): Promise<T> {
    const pending = step();
    // 超时后该步仍会 reject（AbortError）：先挂空 handler，别让它变成 unhandled rejection
    pending.catch(() => {});
    return Promise.race([pending, expired]);
  }

  /**
   * 整次调用（发请求 + 消费 body）都在同一个 deadline 内。
   * T11 审查 I-1：deadline 只覆盖到响应头是不够的——`res.json()` / 读流同样会无限挂起。
   */
  async function withDeadline<T>(timeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const { signal, expired, cleanup } = startDeadline(timeoutMs);
    try {
      return await withExpiry(expired, () => run(signal));
    } finally {
      cleanup();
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
      return withDeadline(req.timeoutMs ?? LLM_REQUEST_TIMEOUT_MS, async (signal) => {
        const res = await fetchImpl(endpoint('/v1/chat/completions'), {
          method: 'POST',
          headers: headers(req.sessionId),
          body: JSON.stringify(payload(req, false)),
          signal,
        });
        if (!res.ok) throw await httpError(res);

        // `res.json()` 在 deadline **之内**：对端发完头后卡住不吐 body 时，
        // 这里会以超时错收口，而不是把调用方永久挂住（T11 审查 I-1）
        const data = (await res.json()) as ChatCompletion;
        const content = data?.choices?.[0]?.message?.content;
        // 只认 content：reasoning_content 是思考过程，拿它当答案等于整段胡说
        const answer = typeof content === 'string' ? content : '';
        if (answer.trim() === '') throw new Error('LLM 未产出 content（reasoning 可能占满预算）');
        return answer;
      });
    },

    async *chatStream(req: LlmChatRequest): AsyncIterable<string> {
      // 生成器要「边收边吐」，没法整体包进 withDeadline；改为让**每一步可能挂住的等待**
      // （发请求 / 读错误体 / 每一次 read）都与同一个 deadline 赛跑。
      const { signal, expired, cleanup } = startDeadline(req.timeoutMs ?? LLM_REQUEST_TIMEOUT_MS);
      try {
        const res = await withExpiry(expired, () =>
          fetchImpl(endpoint('/v1/chat/completions'), {
            method: 'POST',
            headers: headers(req.sessionId),
            body: JSON.stringify(payload(req, true)),
            signal,
          }),
        );
        if (!res.ok) throw await withExpiry(expired, () => httpError(res));
        if (!res.body) throw new Error(`LLM 流式响应没有正文（HTTP ${res.status}）`);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        try {
          for (;;) {
            // 每一次 read 都在 deadline 内：头到了但流不再吐数据时同样以超时错收口
            const { value, done } = await withExpiry(expired, () => reader.read());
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
      } finally {
        cleanup();
      }
    },

    async health(): Promise<boolean> {
      try {
        // 探活只关心状态码，不读 body；deadline 由 withDeadline 自己收口
        const res = await withDeadline(LLM_REQUEST_TIMEOUT_MS, (signal) =>
          fetchImpl(endpoint('/v1/models'), { method: 'GET', headers: headers(), signal }),
        );
        return res.ok;
      } catch {
        return false; // 网络不可达/超时都是「不健康」，调用方只要一个布尔
      }
    },
  };
}
