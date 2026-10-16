/**
 * QA SSE 事件契约（ai-qa-and-mcp）：api 侧构造、web 侧消费，
 * 与 ProjectViewDto 同模式放 @kb/shared，两端共用同一份类型定义。
 * 事件序：meta → (delta|citation|notice|degraded)* → done|error；
 * 「检索未找到」是正常终态（走 done 不走 error），只有失败才走 error。
 */

/** 引用定位：答案中提及的符号 + browse 跳转链接（url 由 buildBrowseUrl 生成） */
export interface QaCitation {
  symbol: string;
  url: string;
  line: number;
}

/** 提示类别：答案中被剥离的「无法访问代码库」类句式 / 上下文被截断 / 项目已停用（project-disable） */
export type QaNoticeKind = 'stripped-sentence' | 'truncated-context' | 'project-disabled';

/** 降级检索（retrieval-only）命中的单条符号信息：LLM 不可用时仍给出可跳转的定位 */
export interface QaDegradedHit {
  name: string;
  kind: string;
  path: string;
  line: number;
  url: string;
}

/** SSE 单事件：event 为判别字段，data 随 event 变体 */
export type QaSseEvent =
  | { event: 'meta'; data: { sessionId: number; userMessageId: number; assistantMessageId: number; cached: boolean; maxRev: number | null } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'citation'; data: QaCitation }
  | { event: 'notice'; data: { kind: QaNoticeKind; symbol?: string; disabledAt?: string } }
  | { event: 'degraded'; data: { mode: 'retrieval-only'; hits: QaDegradedHit[] } }
  | { event: 'done'; data: { citations: QaCitation[]; cached: boolean; stripped: number; elapsedMs: number } }
  | { event: 'error'; data: { message: string } };
