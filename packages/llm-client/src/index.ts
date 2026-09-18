/**
 * `@kb/llm-client`：OpenAI 兼容 LLM 适配层（设计 §5.1）。
 *
 * 刻意保持「薄」：不掺业务提示词、不做重试/限流、不缓存。T17（llm-rag 初审）与
 * T18（claude-headless 健康检查）各自组装提示词与流水线，只共用这里的传输契约——
 * 「400 MissingSessionID」「reasoning_content 不是答案」「预算 ~4× 放大」这三条实测事实
 * 一旦分叉成两份拷贝，就会有一份是错的。
 */
export { X_OPENCODE_SESSION, createLlmClient, newSessionId } from './client';
export type { LlmChatRequest, LlmClient, LlmClientConfig } from './client';
export { parseSseChunk } from './sse';
export type { SseChunk } from './sse';
