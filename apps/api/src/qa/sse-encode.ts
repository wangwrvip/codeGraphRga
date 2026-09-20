import type { QaSseEvent } from '@kb/shared';

/**
 * §5.4 SSE 帧构造（纯函数）：单个 QaSseEvent → 标准两行 SSE 帧，
 * `event:` 行 + `data:` 行 + 空行收尾。T9 控制器对每个事件逐次 res.write 本函数产物。
 * data 一律经 JSON 序列化（含中文原样输出），接收端按 event 判别字段反解。
 */
export function sseEncode(e: QaSseEvent): string {
  return `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`;
}
