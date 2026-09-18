import { describe, expect, it } from 'vitest';
import { parseSseChunk } from './sse';

/**
 * `deepseek-v4.1-flash` 是推理模型：SSE 流里 **先发 `reasoning_content` 再发 `content`**。
 * 只把 `content` 当答案是本适配层最容易写错、且错了最难发现的一处——
 * 一句话中文摘要的正文会整段变成「思考过程」（设计 §5.1 实测事实）。
 * 因此这里把「reasoning 与 content 严格分离」逐条钉住，而不是只测一个 happy path。
 */
describe('parseSseChunk：把 SSE 的一个 data: 行拆成语义块', () => {
  it('data: {"choices":[{"delta":{"reasoning_content":"想"}}]} → { reasoning:"想" }', () => {
    expect(parseSseChunk('data: {"choices":[{"delta":{"reasoning_content":"想"}}]}')).toEqual({ reasoning: '想' });
  });

  it('data: {"choices":[{"delta":{"content":"答"}}]} → { content:"答" }', () => {
    expect(parseSseChunk('data: {"choices":[{"delta":{"content":"答"}}]}')).toEqual({ content: '答' });
  });

  it('data: [DONE] → { done:true }', () => {
    expect(parseSseChunk('data: [DONE]')).toEqual({ done: true });
  });

  it('空行 / 注释行 / 非 data: 前缀 → null', () => {
    expect(parseSseChunk('')).toBeNull();
    expect(parseSseChunk('   ')).toBeNull();
    // SSE 注释（保活心跳）不是语义块
    expect(parseSseChunk(': keep-alive')).toBeNull();
    // 事件名以外的字段行（id:/event:）同样不是
    expect(parseSseChunk('event: message')).toBeNull();
    expect(parseSseChunk('{"choices":[{"delta":{"content":"答"}}]}')).toBeNull();
    // data: 后没有载荷
    expect(parseSseChunk('data:')).toBeNull();
  });

  it('同一 delta 同时含 reasoning_content 与 content → 两者都返回，互不污染', () => {
    const line = 'data: {"choices":[{"delta":{"reasoning_content":"想","content":"答"}}]}';

    expect(parseSseChunk(line)).toEqual({ reasoning: '想', content: '答' });
  });

  it('非法 JSON（代理/网关插入的杂物）→ null，不抛错打断整条流', () => {
    expect(parseSseChunk('data: {not json')).toBeNull();
    // 结构合法但没有可取增量（如空 delta、只有 role 的首帧）→ 也视为无语义块
    expect(parseSseChunk('data: {"choices":[{"delta":{}}]}')).toBeNull();
    expect(parseSseChunk('data: {"choices":[]}')).toBeNull();
  });
});
