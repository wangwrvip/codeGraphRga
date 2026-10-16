import type { QaCitation, QaDegradedHit, QaNoticeKind, QaSseEvent } from '@kb/shared';

/**
 * 问答页的**纯逻辑**（T10）——可测逻辑全部出 SFC（仓规）。
 *
 * 为什么不放在 `.vue` 里：本仓 `.vue` 组件不做单测（`environment: 'node'`，无 jsdom），
 * 组件类型由构建期 vue-tsc 把守，模板接线由 qa-wiring.spec.ts 源码断言把守，
 * 而这里的三块逻辑——SSE 流拆包、助手回合状态机、标题展示截断——必须有真实断言。
 * 本模块只做「给定输入 → 返回输出」的纯变换，不碰网络、不碰 Vue 响应式：
 * SFC 负责发请求，拿到结果后换引用触发重渲染（notification-list.ts 同纪律）。
 */

// ---------------------------------------------------------------------------
// SSE 流拆包器：跨 chunk 缓冲、按空行分帧、坏帧跳过不抛
// ---------------------------------------------------------------------------

/** 本协议的封闭事件族（@kb/shared qa-events）：未知事件名无法定型，解析时跳过 */
const KNOWN_EVENTS: ReadonlySet<string> = new Set(['meta', 'delta', 'citation', 'notice', 'degraded', 'done', 'error']);

/**
 * 单帧解析：`event: <名>` 行 + 一或多行 `data:` 行。缺 data 行、缺 event 行、
 * data 非法 JSON、事件名不在封闭事件族内，一律返回 null（坏帧跳过，绝不抛出）——
 * 流式解析器抛错会让整条问答流崩掉，而坏帧只该损失那一帧。
 */
function parseFrame(frame: string): QaSseEvent | null {
  let event = '';
  const dataLines: string[] = [];
  for (const raw of frame.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw; // 行尾容忍 CRLF（帧边界仍以 LF 空行为准，服务端恒 LF）
    if (line === '' || line.startsWith(':')) continue; // 空行 / SSE 注释行
    if (line.startsWith('event:')) event = line.slice('event:'.length).trimStart();
    else if (line.startsWith('data:')) dataLines.push(line.slice('data:'.length).trimStart());
    // 其余字段（id:/retry: 等）本协议不用，忽略
  }
  if (event === '' || dataLines.length === 0) return null;
  if (!KNOWN_EVENTS.has(event)) return null;
  try {
    // SSE 规范允许多个 data: 行（按行拼接）；本协议服务端每帧只发一行，拼接是规范兼容的兜底
    return { event, data: JSON.parse(dataLines.join('\n')) } as QaSseEvent;
  } catch {
    return null;
  }
}

/**
 * SSE 流式拆包器：`push` 一段解码后的文本，返回其中**完整帧**解析出的事件序列。
 * 帧边界是空行（`\n\n`）；不完整的尾帧留在内部缓冲等下一个 chunk（拆包器是
 * 有状态的——每个问答流新建一个实例，不得跨流复用）。
 */
export function createSseParser(): { push(chunk: string): QaSseEvent[] } {
  let buf = '';
  return {
    push(chunk: string): QaSseEvent[] {
      buf += chunk;
      const events: QaSseEvent[] = [];
      let sep = buf.indexOf('\n\n');
      while (sep >= 0) {
        const parsed = parseFrame(buf.slice(0, sep));
        buf = buf.slice(sep + 2);
        if (parsed) events.push(parsed);
        sep = buf.indexOf('\n\n');
      }
      return events;
    },
  };
}

// ---------------------------------------------------------------------------
// 回合状态机：逐事件归约出助手回合的渲染态
// ---------------------------------------------------------------------------

export type QaTurnStatus = 'streaming' | 'done' | 'degraded' | 'cached';

/** 一个助手回合的渲染态（SFC 据此渲染，自己不再持有任何问答逻辑） */
export interface QaTurnState {
  answerText: string;
  citations: QaCitation[];
  /** 展示给用户的提示条文案（剥离/截断/失败原因） */
  notices: string[];
  /** 被剥离的句数（done 事件带回权威计数） */
  stripped: number;
  status: QaTurnStatus;
  /** 降级（纯检索）命中列表：仅流内 degraded 事件携带；历史消息未持久化、恒为空数组 */
  degradedHits: QaDegradedHit[];
}

export function createTurn(): QaTurnState {
  return { answerText: '', citations: [], notices: [], stripped: 0, status: 'streaming', degradedHits: [] };
}

/** notice 事件归约：stripped-sentence 计入剥离计数，truncated-context 只出提示，project-disabled 只出标注 */
function applyNotice(state: QaTurnState, kind: QaNoticeKind, symbol: string | undefined): QaTurnState {
  if (kind === 'stripped-sentence') {
    const detail = symbol ? `关于「${symbol}」的部分内容` : '部分内容';
    return { ...state, notices: [...state.notices, `${detail}因未能定位到代码库已被剥离`], stripped: state.stripped + 1 };
  }
  if (kind === 'project-disabled') {
    // 文案不带日期：避免时区歧义；disabledAt 留给未来更精确的展示
    return { ...state, notices: [...state.notices, '该项目已停用（不再维护），知识库内容可能滞后，回答仅供参考'] };
  }
  return { ...state, notices: [...state.notices, '上下文超出预算已被截断，回答可能不完整'] };
}

/**
 * 逐事件归约（纯函数，返回新对象——SFC 换引用才触发重渲染）。
 *
 * 终态语义：done 只把「仍在 streaming」归为 done；cached / degraded 是比 done 更强的
 * 终态标注（缓存回放、降级纯检索），一旦置入就不被后续 done 覆盖——否则徽标/横幅
 * 会在流结束瞬间闪灭。error 事件在状态枚举（简报权威）里没有对应值：
 * 以提示条呈现失败原因并终止流式光标。
 */
export function applyEvent(state: QaTurnState, e: QaSseEvent): QaTurnState {
  switch (e.event) {
    case 'meta':
      return e.data.cached ? { ...state, status: 'cached' } : state;
    case 'delta':
      return { ...state, answerText: state.answerText + e.data.text };
    case 'citation':
      return { ...state, citations: [...state.citations, { ...e.data }] };
    case 'notice':
      return applyNotice(state, e.data.kind, e.data.symbol);
    case 'degraded':
      return { ...state, status: 'degraded', degradedHits: [...e.data.hits] };
    case 'done':
      return { ...state, stripped: e.data.stripped, status: state.status === 'streaming' ? 'done' : state.status };
    case 'error':
      return {
        ...state,
        notices: [...state.notices, `问答失败：${e.data.message}`],
        status: state.status === 'streaming' ? 'done' : state.status,
      };
  }
}

// ---------------------------------------------------------------------------
// 历史消息 → 回合渲染态（打开会话时与流式回合同形渲染）
// ---------------------------------------------------------------------------

/** 会话详情里的单条消息（与 api.ts 的 QaMessageInfo 同形；独立声明以免反向依赖 axios 实例） */
export interface QaHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
  citations: QaCitation[] | null;
  cached: boolean;
  degraded: boolean;
}

/** 对话行：用户问句是纯文本，助手回合带完整渲染态 */
export type QaTurnRow =
  | { role: 'user'; text: string }
  | { role: 'assistant'; state: QaTurnState };

/**
 * 落库的助手消息 → 渲染态（assistant 专用；turnsFromMessages 负责按 role 分派）。
 * 历史消息未持久化剥离计数与降级 hits：stripped 恒 0、degradedHits 恒空，
 * 降级语义以 notices 里的一条说明呈现。
 */
export function turnFromMessage(m: QaHistoryMessage): QaTurnState {
  const status: QaTurnStatus = m.cached ? 'cached' : m.degraded ? 'degraded' : 'done';
  const notices = m.degraded ? ['该回答在降级（纯检索）模式下生成：仅含检索命中的符号定位，无模型作答'] : [];
  return {
    answerText: m.content,
    citations: m.citations ?? [],
    notices,
    stripped: 0,
    status,
    degradedHits: [],
  };
}

/** 会话详情消息列表 → 对话行序列（保持原序；user/assistant 交错还原） */
export function turnsFromMessages(messages: readonly QaHistoryMessage[]): QaTurnRow[] {
  return messages.map((m) =>
    m.role === 'user' ? { role: 'user', text: m.content } : { role: 'assistant', state: turnFromMessage(m) },
  );
}

// ---------------------------------------------------------------------------
// 会话标题展示截断（服务端已按 QA_SESSION_TITLE_MAX 截过；这里只做展示兜底）
// ---------------------------------------------------------------------------

/** 超长截断加省略号；不超过上限原样返回 */
export function displayTitle(t: string, max = 40): string {
  return t.length > max ? t.slice(0, max) + '…' : t;
}
