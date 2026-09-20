import { describe, expect, it } from 'vitest';
import type { QaSseEvent } from '@kb/shared';
import { sseEncode } from './sse-encode';

/**
 * §5.4 SSE 帧构造：`event: <名>` + `data: <JSON>` 两行、以空行收尾。
 * 语义约束：帧格式必须是两行 + 空行（T9 控制器逐事件 res.write）；
 * data 必须是可反解 JSON（前端按判别字段解析）。
 */
describe('sseEncode', () => {
  it("meta 事件编码为 'event: meta\\ndata: {...}\\n\\n' 两行帧，data 可反解回原对象", () => {
    const e: QaSseEvent = {
      event: 'meta',
      data: { sessionId: 1, userMessageId: 2, assistantMessageId: 3, cached: false, maxRev: 4156 },
    };
    const frame = sseEncode(e);
    expect(frame).toBe(`event: meta\ndata: ${JSON.stringify(e.data)}\n\n`);
    const lines = frame.split('\n');
    expect(lines[0]).toBe('event: meta');
    expect(JSON.parse(lines[1].slice('data: '.length))).toEqual(e.data);
  });

  it('七种事件类型都能编码：逐一断言 event 行与 data 可反解', () => {
    const samples: QaSseEvent[] = [
      { event: 'meta', data: { sessionId: 1, userMessageId: 2, assistantMessageId: 3, cached: true, maxRev: null } },
      { event: 'delta', data: { text: '句级增量文本。' } },
      { event: 'citation', data: { symbol: 'picStore', url: 'http://browse/x#L3', line: 3 } },
      { event: 'notice', data: { kind: 'stripped-sentence', symbol: 'ghostSym' } },
      {
        event: 'degraded',
        data: { mode: 'retrieval-only', hits: [{ name: 'picStore', kind: 'method', path: 'a/b.ts', line: 3, url: 'http://browse/x#L3' }] },
      },
      { event: 'done', data: { citations: [{ symbol: 'picStore', url: 'http://browse/x#L3', line: 3 }], cached: false, stripped: 1, elapsedMs: 42 } },
      { event: 'error', data: { message: '失败原因' } },
    ];
    for (const e of samples) {
      const frame = sseEncode(e);
      const lines = frame.split('\n');
      // 两行帧 + 空行收尾：split 出「event 行 / data 行 / 空行 / 末尾空串」四段
      expect(lines).toHaveLength(4);
      expect(lines[0]).toBe(`event: ${e.event}`);
      expect(lines[1].startsWith('data: ')).toBe(true);
      expect(lines[2]).toBe('');
      expect(lines[3]).toBe('');
      expect(JSON.parse(lines[1].slice('data: '.length))).toEqual(e.data);
    }
  });
});
