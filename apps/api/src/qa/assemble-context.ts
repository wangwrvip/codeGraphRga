import type { SearchHit, SymbolRef } from '@kb/codegraph-client';
import type { ContextSnippet } from '@kb/shared';
import { buildBrowseUrl, QA_HISTORY_MAX_CHARS, QA_TOP_SYMBOLS } from '@kb/shared';
import type { FtsRow } from '@kb/kb-core';
import { TRUNCATION_MARK } from '@kb/kb-core';

/**
 * §5.2 检索结果的合并去重与上下文组装——**纯函数、零 IO**，唯一调用方是 qa.service（T9）。
 * 预算单位与 budget.ts 同口径：UTF-16 code unit（`String.length`），只求量级可控。
 */

/** 检索合并后的一个命中符号：url 是给用户/引用校验用的定位链接（唯一生成点 buildBrowseUrl） */
export interface RetrievedSymbol {
  name: string;
  kind: string;
  path: string;
  line: number;
  url: string;
  score: number;
  source: 'symbol' | 'full';
}

/** 合并去重键：同名同文件同行才算「同一个符号」（索引里同名不同文件是两个真实节点） */
const keyOf = (name: string, path: string, line: number): string => `${name}@${path}:${line}`;

/**
 * 符号检索（codegraph query）与全文检索（FTS5）两路命中合并去重，按「source 优先
 * （'symbol' 恒在 'full' 前）、score 降序」取 top `QA_TOP_SYMBOLS` 个。
 *
 * - 同键两路都命中 → 保留 symbol 路（结构化检索的 score 更可信）；
 * - 排序主键写死 source：符号命中是**结构化精确信号**（名字/前缀匹配到真实符号节点），
 *   FTS 是噪声面大的补充——尤其中文 FTS 只能整段短语匹配，泛词的模糊 FTS 命中不该
 *   挤占 top 名额稀释符号命中。旧实现按 score 一刀切，「symbol 在前」只是「FTS 恰好
 *   记 0 分 + sort 稳定保插入序」的巧合；现在把该不变量变成显式结构保证，不再依赖
 *   score 数值口径（FTS 行没有 score → 记 0，只是哨兵值，不代表相关度）；
 * - 同 source 内部按 score 降序，同分靠稳定序（ES2019+ 的 sort 稳定）保输入序；
 * - url 在这里统一生成，调用方（引用校验/降级 hits 事件）直接消费，不再各自拼链接。
 */
export function mergeSymbolHits(symbolHits: SearchHit[], ftsHits: FtsRow[], productSlug: string, projectSlug: string): RetrievedSymbol[] {
  const merged = new Map<string, RetrievedSymbol>();
  for (const h of symbolHits) {
    const key = keyOf(h.name, h.path, h.line);
    if (merged.has(key)) continue;
    merged.set(key, {
      name: h.name,
      kind: h.kind,
      path: h.path,
      line: h.line,
      score: h.score,
      source: 'symbol',
      url: buildBrowseUrl({ productSlug, projectSlug, path: h.path, line: h.line }),
    });
  }
  for (const r of ftsHits) {
    const key = keyOf(r.name, r.path, r.line);
    if (merged.has(key)) continue; // symbol 来源优先于 full
    merged.set(key, {
      name: r.name,
      kind: r.kind,
      path: r.path,
      line: r.line,
      score: 0,
      source: 'full',
      url: buildBrowseUrl({ productSlug, projectSlug, path: r.path, line: r.line }),
    });
  }
  // source 主键（symbol 恒在 full 前）+ score 次键降序；比较器显式写 -1/1 而非布尔减法，
  // 避免 score 出现 NaN 时退化为 0（tie）导致两路混排
  return [...merged.values()]
    .sort((a, b) => (a.source === b.source ? b.score - a.score : a.source === 'symbol' ? -1 : 1))
    .slice(0, QA_TOP_SYMBOLS);
}

/** QA 的一个先前对话轮次（T9 负责把轮数截到 ≤QA_HISTORY_MAX_TURNS 再传入） */
export interface QaHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AssembleInput {
  symbols: RetrievedSymbol[];
  /** ≤QA_MAX_SOURCE_SYMBOLS 个符号的源码片段（T9 编排取） */
  sources: ContextSnippet[];
  /** top QA_CALLER_SYMBOLS 个符号的调用方列表（T9 编排取） */
  callers: Array<{ symbol: string; refs: SymbolRef[] }>;
  /** ≤QA_README_MAX_CHARS，超长由 T9 截好传入；读不到传 null */
  readme: string | null;
  /** 已截断轮数的先前对话 */
  history: QaHistoryTurn[];
}

export interface AssembleResult {
  contextPrompt: string;
  truncated: boolean;
}

/** 进 prompt 的每个字符都要计费，段落标题是常量而非拼接产物 */
const HIST_HEADER = '## 对话历史';
const SOURCE_HEADER = '## 检索到的源码';
const CALLER_HEADER = '## 调用关系';
const README_HEADER = '## README';
const HITS_HEADER = '## 检索命中';

/** 「这个符号没取到调用方」与「被预算截断」是两件事，各自有说法（与 formatImpact 同款区分） */
const NO_CALLERS = '（无调用方记录）';

const renderTurn = (t: QaHistoryTurn): string => `${t.role}: ${t.content}`;
const renderSnippet = (s: ContextSnippet): string => `### ${s.path}:${s.line}\n${s.text}`;
const renderCallers = (c: { symbol: string; refs: SymbolRef[] }): string =>
  `${c.symbol} ← ${c.refs.length > 0 ? c.refs.map((r) => `${r.name}(${r.path}:${r.line})`).join(', ') : NO_CALLERS}`;
const renderHit = (s: RetrievedSymbol): string => `- ${s.name}(${s.kind}) ${s.path}:${s.line}`;

interface FittedSection {
  text: string | null;
  dropped: boolean;
  used: number;
}

/**
 * 一组「原子条目」按预算装填：单条装不下**整条丢弃、继续试后面的条目**（pickContext
 * 语义，不做半条截断——半段源码会让模型把它读成「完整的样子」）。段标题只有至少一条
 * 装得下时才随首条一起入账（不会出现光秃秃的标题）；`overhead` 是本段作为非首段时
 * 与上一段之间的换行开销。整段为空 → `text: null`，prompt 里不出现该段。
 */
function fitSection(header: string, items: string[], remaining: number, overhead: number): FittedSection {
  if (items.length === 0) return { text: null, dropped: false, used: 0 };
  const parts: string[] = [];
  let used = 0;
  let first = true;
  let dropped = false;
  for (const item of items) {
    const cost = (first ? overhead + header.length + 1 : 1) + item.length;
    if (used + cost > remaining) {
      dropped = true;
      continue;
    }
    used += cost;
    parts.push(item);
    first = false;
  }
  if (parts.length === 0) return { text: null, dropped, used: 0 };
  return { text: `${header}\n${parts.join('\n')}`, dropped, used };
}

/**
 * 组装 QA 上下文 prompt（§5.2/决策 1）。检索段的优先级**写死**：命中符号源码 > 调用关系
 * > README；历史段不参与该竞争——预算内**先装历史**（封顶 `QA_HISTORY_MAX_CHARS`），
 * 剩余全部给检索段。
 *
 * 历史段的保留规则与检索段不同：按「最新连续段」装填（从最新往最旧装，装不下即停），
 * 丢的是**最旧前缀**——历史中间挖洞（跳过大轮保小轮）会让模型把不连续的对话当完整。
 *
 * 任何一段发生了丢弃 → `truncated: true` 且 prompt 尾部追加 `TRUNCATION_MARK`；
 * 标记本身也要装得下（与 flattenDiff 同款取舍：装不下就退回不带标记的结果，
 * 但 truncated 照真报——「说不说得出口」与「是不是真的」是两件事）。
 */
export function assembleQaContext(input: AssembleInput, budgetChars: number): AssembleResult {
  const parts: string[] = [];
  let usedTotal = 0;
  let truncated = false;
  const commit = (sec: FittedSection): void => {
    if (sec.dropped) truncated = true;
    if (sec.text === null) return;
    parts.push(sec.text);
    usedTotal += sec.used;
  };

  // —— 历史段先行：预算 = min(QA_HISTORY_MAX_CHARS, 总预算)；从最新往最旧装，装不下即停
  const histBudget = Math.min(QA_HISTORY_MAX_CHARS, budgetChars);
  const keptTurns: string[] = [];
  let histUsed = 0;
  let histDropped = false;
  for (let i = input.history.length - 1; i >= 0; i--) {
    const line = renderTurn(input.history[i]);
    const cost = (keptTurns.length === 0 ? HIST_HEADER.length + 1 : 1) + line.length;
    if (histUsed + cost > histBudget) {
      histDropped = true;
      break;
    }
    keptTurns.unshift(line);
    histUsed += cost;
  }
  commit({
    text: keptTurns.length > 0 ? `${HIST_HEADER}\n${keptTurns.join('\n')}` : null,
    dropped: histDropped,
    used: histUsed,
  });

  // —— 检索段：剩余预算内按优先级装填（源码 > 调用关系 > README > 命中清单）。
  // 命中清单是本函数对简报的最小补全：`symbols` 入参必须可消费——清单让模型在源码
  // 被预算丢弃后仍知道检索命中了哪些符号（引用校验的锚点）；排在最后，预算紧张时先丢。
  let remaining = budgetChars - usedTotal;
  const renderAndCommit = (header: string, items: string[]): void => {
    const sec = fitSection(header, items, remaining, parts.length > 0 ? 1 : 0);
    remaining -= sec.used;
    commit(sec);
  };
  renderAndCommit(SOURCE_HEADER, input.sources.map(renderSnippet));
  renderAndCommit(CALLER_HEADER, input.callers.map(renderCallers));
  if (input.readme) renderAndCommit(README_HEADER, [input.readme]);
  renderAndCommit(HITS_HEADER, input.symbols.map(renderHit));

  const body = parts.join('\n');
  if (!truncated) return { contextPrompt: body, truncated: false };
  const withMark = `${body}\n${TRUNCATION_MARK}`;
  return { contextPrompt: withMark.length <= budgetChars ? withMark : body, truncated: true };
}
