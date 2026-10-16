import { describe, expect, it } from 'vitest';
import type { QaSseEvent } from '@kb/shared';
import { applyEvent, createSseParser, createTurn, displayTitle, turnFromMessage, turnsFromMessages } from './qa-view-model';

/**
 * qa-view-model 纯函数单测（T10）。
 *
 * 仓规：.vue 组件不做单测——问答页的可测逻辑（SSE 拆包器、回合状态机、标题截断、
 * 历史消息映射）全部落在 qa-view-model.ts，这里逐一钉住行为；模板接线由
 * qa-wiring.spec.ts 的源码断言把守，组件类型由 vue-tsc 把守。
 */

// ---------------------------------------------------------------------------
// SSE 拆包器（跨 chunk 缓冲、按空行分帧、坏帧跳过不抛）
// ---------------------------------------------------------------------------

describe('SSE 拆包器', () => {
  it("单帧：'event: delta\\ndata: {\"text\":\"a\"}\\n\\n' 一帧 → 1 个 delta 事件", () => {
    const p = createSseParser();
    const events = p.push('event: delta\ndata: {"text":"a"}\n\n');
    expect(events).toEqual([{ event: 'delta', data: { text: 'a' } }]);
  });

  it('跨 chunk：event 行被从中间切断，拼帧后仍解析正确', () => {
    const p = createSseParser();
    // 第一段只到 'event: del'——不完整帧必须留在缓冲里，一个事件都不出
    expect(p.push('event: del')).toEqual([]);
    const events = p.push('ta\ndata: {"text":"b"}\n\n');
    expect(events).toEqual([{ event: 'delta', data: { text: 'b' } }]);
  });

  it('跨 chunk：data 行 JSON 中间被切断也能拼回', () => {
    const p = createSseParser();
    expect(p.push('event: delta\ndata: {"te')).toEqual([]);
    const events = p.push('xt":"尾"}\n\n');
    expect(events).toEqual([{ event: 'delta', data: { text: '尾' } }]);
  });

  it('多帧一次 push → 依序产出；坏帧（无 data 行）跳过不抛', () => {
    const p = createSseParser();
    const events = p.push(
      'event: meta\ndata: {"sessionId":1,"userMessageId":2,"assistantMessageId":3,"cached":false,"maxRev":4156}\n\n'
      + 'event: ping\n\n'
      + 'event: delta\ndata: {"text":"x"}\n\n',
    );
    // 'event: ping' 无 data 行是坏帧：跳过，且不影响前后两帧的顺序
    expect(events.map((e) => e.event)).toEqual(['meta', 'delta']);
    expect(events[0]).toMatchObject({ event: 'meta', data: { sessionId: 1, cached: false, maxRev: 4156 } });
    expect(events[1]).toMatchObject({ event: 'delta', data: { text: 'x' } });
  });

  it('坏帧变体：data 不是合法 JSON、未知事件名，同样跳过不抛', () => {
    const p = createSseParser();
    const events = p.push(
      'event: delta\ndata: {不是json\n\n'
      + 'event: 将来才有的新事件\ndata: {"whatever":true}\n\n'
      + 'event: delta\ndata: {"text":"y"}\n\n',
    );
    // 事件族是封闭联合（QaSseEvent）：非法 data 与无法定型的未知事件名都不能混进结果
    expect(events.map((e) => e.event)).toEqual(['delta']);
    expect(events[0]).toMatchObject({ data: { text: 'y' } });
  });

  it('不完整尾帧留在缓冲：push 只产出完整帧，剩余部分等下一个 chunk', () => {
    const p = createSseParser();
    const events = p.push('event: delta\ndata: {"text":"完"}\n\nevent: delta\ndata: {"text":"半');
    expect(events).toEqual([{ event: 'delta', data: { text: '完' } }]);
    // 补上尾帧的收尾空行后立即产出
    expect(p.push('"}\n\n')).toEqual([{ event: 'delta', data: { text: '半' } }]);
  });
});

// ---------------------------------------------------------------------------
// 回合状态机（逐事件归约出助手回合的渲染态）
// ---------------------------------------------------------------------------

/** 驱动用：从初始态依序归约一串事件 */
const feed = (events: QaSseEvent[]): ReturnType<typeof createTurn> => events.reduce(applyEvent, createTurn());

describe('回合状态机', () => {
  const META_NORMAL = {
    sessionId: 1, userMessageId: 11, assistantMessageId: 21, cached: false, maxRev: 4156,
  } as const;

  it("状态机：meta → delta×2 → citation → done → status='done'、answerText 拼接、citations 收集", () => {
    const st = feed([
      { event: 'meta', data: { ...META_NORMAL } },
      { event: 'delta', data: { text: '这个类在' } },
      { event: 'delta', data: { text: 'StorePicMgr 中。' } },
      { event: 'citation', data: { symbol: 'StorePicMgr', url: '/browse/surveillance/fgv100/lib/StorePicMgr.c', line: 513 } },
      { event: 'done', data: { citations: [], cached: false, stripped: 0, elapsedMs: 123 } },
    ]);
    expect(st.status).toBe('done');
    expect(st.answerText).toBe('这个类在StorePicMgr 中。');
    expect(st.citations).toEqual([
      { symbol: 'StorePicMgr', url: '/browse/surveillance/fgv100/lib/StorePicMgr.c', line: 513 },
    ]);
    expect(st.stripped).toBe(0);
    expect(st.notices).toEqual([]);
  });

  it("状态机：cached meta → status='cached'，且回放 delta 之后 done 不把 cached 冲掉", () => {
    let st = applyEvent(createTurn(), { event: 'meta', data: { ...META_NORMAL, cached: true } });
    expect(st.status).toBe('cached');
    // 缓存回放路径同样走 delta 逐段下发——只追加文本，不动 cached 标注
    st = applyEvent(st, { event: 'delta', data: { text: '回放的答案。' } });
    expect(st.answerText).toBe('回放的答案。');
    st = applyEvent(st, { event: 'done', data: { citations: [], cached: true, stripped: 0, elapsedMs: 1 } });
    expect(st.status).toBe('cached');
  });

  it("状态机：degraded 事件 → status='degraded' 且 hits 暴露，done 不覆盖", () => {
    let st = applyEvent(createTurn(), {
      event: 'degraded',
      data: { mode: 'retrieval-only', hits: [{ name: 'picStore', kind: 'method', path: 'a/b.c', line: 3, url: '/browse/x#L3' }] },
    });
    expect(st.status).toBe('degraded');
    expect(st.degradedHits).toEqual([
      { name: 'picStore', kind: 'method', path: 'a/b.c', line: 3, url: '/browse/x#L3' },
    ]);
    st = applyEvent(st, { event: 'done', data: { citations: [], cached: false, stripped: 0, elapsedMs: 9 } });
    expect(st.status).toBe('degraded');
  });

  it('状态机：notice stripped-sentence → notices 增、stripped 计数；done 带 stripped 收口', () => {
    let st = applyEvent(createTurn(), { event: 'notice', data: { kind: 'stripped-sentence', symbol: 'ghostSym' } });
    expect(st.notices).toHaveLength(1);
    expect(st.notices[0]).toContain('ghostSym');
    expect(st.stripped).toBe(1);
    st = applyEvent(st, { event: 'notice', data: { kind: 'stripped-sentence' } });
    expect(st.stripped).toBe(2);
    // done.stripped 是权威计数：以终态事件为准回填
    st = applyEvent(st, { event: 'done', data: { citations: [], cached: false, stripped: 2, elapsedMs: 7 } });
    expect(st.stripped).toBe(2);
    expect(st.status).toBe('done');
  });

  it('状态机：truncated-context 只增提示不增剥离计数；error 事件终止流式并以提示呈现', () => {
    let st = applyEvent(createTurn(), { event: 'notice', data: { kind: 'truncated-context' } });
    expect(st.notices).toHaveLength(1);
    expect(st.stripped).toBe(0);
    st = applyEvent(st, { event: 'error', data: { message: '问答处理失败，请稍后重试' } });
    expect(st.notices.some((n) => n.includes('问答处理失败'))).toBe(true);
    // 状态枚举没有 error 值（简报权威）：错误以提示条呈现，但流式光标必须停
    expect(st.status).toBe('done');
  });

  it('notice project-disabled → 出停用提示条（与既有两个 kind 各一条，不互相吞）', () => {
    let st = applyEvent(createTurn(), { event: 'notice', data: { kind: 'project-disabled', disabledAt: '2026-10-16T00:00:00.000Z' } });
    expect(st.notices).toHaveLength(1);
    expect(st.notices[0]).toContain('该项目已停用');
    expect(st.notices[0]).toContain('仅供参考');
    st = applyEvent(st, { event: 'notice', data: { kind: 'truncated-context' } });
    expect(st.notices).toHaveLength(2);   // 不是互斥分支
  });

  it('notice 先于 meta 到达仍可渲染（事件序容忍 notice 提前）', () => {
    // META_NORMAL 是本 describe（'回合状态机'，spec:81）里已有的常量，直接用，别再造一份
    const st = applyEvent(applyEvent(createTurn(), { event: 'notice', data: { kind: 'project-disabled' } }),
      { event: 'meta', data: { ...META_NORMAL } });
    expect(st.notices).toHaveLength(1);
    expect(st.status).toBe('streaming');
  });
});

// ---------------------------------------------------------------------------
// displayTitle（会话标题展示兜底截断）
// ---------------------------------------------------------------------------

describe('displayTitle', () => {
  it('超长截断加省略号；恰好等于上限不截断', () => {
    expect(displayTitle('a'.repeat(41))).toBe('a'.repeat(40) + '…');
    expect(displayTitle('a'.repeat(40))).toBe('a'.repeat(40));
    expect(displayTitle('新会话')).toBe('新会话');
  });

  it('上限可自定义（默认 40）', () => {
    expect(displayTitle('一二三四五六七八九十一'.repeat(3), 10)).toBe('一二三四五六七八九十' + '…');
  });
});

// ---------------------------------------------------------------------------
// 历史消息 → 回合渲染态（打开会话时把落库消息映射成与流式回合同形的渲染态）
// ---------------------------------------------------------------------------

describe('历史消息映射', () => {
  it('普通助手消息 → status done；citations 为 null 时展开为空数组', () => {
    const st = turnFromMessage({ role: 'assistant', content: '落库的答案。', citations: null, cached: false, degraded: false });
    expect(st.status).toBe('done');
    expect(st.answerText).toBe('落库的答案。');
    expect(st.citations).toEqual([]);
  });

  it('cached / degraded 消息 → 对应终态标注；degraded 的 hits 未持久化、恒为空', () => {
    const cached = turnFromMessage({ role: 'assistant', content: '回放', citations: null, cached: true, degraded: false });
    expect(cached.status).toBe('cached');
    const degraded = turnFromMessage({ role: 'assistant', content: '降级答案', citations: null, cached: false, degraded: true });
    expect(degraded.status).toBe('degraded');
    expect(degraded.degradedHits).toEqual([]);
    expect(degraded.notices).toHaveLength(1);
  });

  it('turnsFromMessages：user/assistant 交错消息按原序还原为对话行', () => {
    const rows = turnsFromMessages([
      { role: 'user', content: '第一问', citations: null, cached: false, degraded: false },
      { role: 'assistant', content: '第一答', citations: null, cached: false, degraded: false },
      { role: 'user', content: '第二问', citations: null, cached: false, degraded: false },
    ]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({ role: 'user', text: '第一问' });
    expect(rows[1]).toMatchObject({ role: 'assistant' });
    if (rows[1].role === 'assistant') {
      expect(rows[1].state.answerText).toBe('第一答');
      expect(rows[1].state.status).toBe('done');
    }
    expect(rows[2]).toEqual({ role: 'user', text: '第二问' });
  });
});
