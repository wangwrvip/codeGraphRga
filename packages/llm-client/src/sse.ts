/**
 * OpenAI 兼容 SSE 流的**语义拆分**：一行 → 一个块。
 *
 * `deepseek-v4.1-flash` 是推理模型：同一轮回答里先流 `reasoning_content`（思考过程），
 * 再流 `content`（真正的答案）。本函数**只做拆分、不做取舍**——「丢 reasoning、只认 content」
 * 是调用方的纪律（见 `client.ts` 的 `chatStream`），放在这里会让拆分本身也能被单独验证。
 */
export interface SseChunk {
  /** 思考增量（推理模型专有）。调用方**不得**把它当答案 */
  reasoning?: string;
  /** 答案增量 */
  content?: string;
  /** 收到 `data: [DONE]`：流正常结束 */
  done?: boolean;
}

/** SSE 的字段行前缀（`data:xxx` 与 `data: xxx` 都合法） */
const DATA_PREFIX = 'data:';

/** 流结束哨兵（OpenAI 兼容实现的惯例，不是 JSON） */
const DONE_SENTINEL = '[DONE]';

/**
 * 解析一行；不是语义块（空行 / `:` 注释保活 / `event:`·`id:` 等字段行 / 无效载荷）→ `null`。
 *
 * 对**非法 JSON 与空 delta 一律返回 null 而不是抛错**：网关/代理往流里插一行杂物很常见，
 * 一行坏了不该把整条回答打断（调用方只需要「有没有增量」这一个信号）。
 */
export function parseSseChunk(line: string): SseChunk | null {
  const trimmed = line.trim();
  if (trimmed === '' || trimmed.startsWith(':')) return null;
  if (!trimmed.startsWith(DATA_PREFIX)) return null;

  const payload = trimmed.slice(DATA_PREFIX.length).trim();
  if (payload === '') return null;
  if (payload === DONE_SENTINEL) return { done: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }

  const delta = (parsed as { choices?: Array<{ delta?: Record<string, unknown> }> } | null)?.choices?.[0]?.delta;
  const chunk: SseChunk = {};
  const reasoning = delta?.reasoning_content;
  const content = delta?.content;
  // 空串增量没有信息量（有些实现会先发一帧空的 content），当成「无块」而不是「空答案」
  if (typeof reasoning === 'string' && reasoning !== '') chunk.reasoning = reasoning;
  if (typeof content === 'string' && content !== '') chunk.content = content;
  return Object.keys(chunk).length > 0 ? chunk : null;
}
