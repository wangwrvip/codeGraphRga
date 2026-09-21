import { describe, expect, it } from 'vitest';
import type { SearchHit } from '@kb/codegraph-client';
import type { ContextSnippet } from '@kb/shared';
import { buildBrowseUrl } from '@kb/shared';
import type { FtsRow } from '@kb/kb-core';
import { TRUNCATION_MARK } from '@kb/kb-core';
import { assembleQaContext, mergeSymbolHits, type RetrievedSymbol } from './assemble-context';

/**
 * §5.2 检索组装：合并去重（mergeSymbolHits）与预算组装（assembleQaContext）。
 * 两条核心语义：
 * 1. 合并键是 name@path:line（同名同文件同行才是同一个符号），symbol 来源优先于 full；
 * 2. 组装是**整条装填**（pickContext 语义：不做半条截断，单条装不下整条丢弃），
 *    优先级 源码 > 调用关系 > README（§5.2/决策 1），历史段先装且封顶 QA_HISTORY_MAX_CHARS。
 */

const sym = (name: string, path: string, line: number, score: number): SearchHit => ({
  name,
  kind: 'function',
  path,
  line,
  endLine: line,
  language: 'c',
  score,
});

const fts = (name: string, path: string, line: number): FtsRow => ({ name, kind: 'function', path, line });

const hit = (name: string, path: string, line: number): RetrievedSymbol => ({
  name,
  kind: 'function',
  path,
  line,
  url: buildBrowseUrl({ productSlug: 'surveillance', projectSlug: 'fgv100', path, line }),
  score: 1,
  source: 'symbol',
});

describe('mergeSymbolHits', () => {
  it('两路同键去重且 symbol 来源优先；FTS 行无 score 记 0；url 由 buildBrowseUrl 生成', () => {
    const merged = mergeSymbolHits(
      [sym('picStore_DISK', 'libStore/StorePicMgr.c', 513, 9), sym('liveData', 'sip/a.c', 10, 5)],
      [fts('picStore_DISK', 'libStore/StorePicMgr.c', 513), fts('diskWrite', 'io/d.c', 1)],
      'surveillance',
      'fgv100',
    );

    expect(merged).toHaveLength(3);
    // 同键两路都命中 → 保留 symbol 路（score 用符号检索的 9，不是 full 的 0）
    expect(merged[0]).toEqual({
      name: 'picStore_DISK',
      kind: 'function',
      path: 'libStore/StorePicMgr.c',
      line: 513,
      url: '/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513',
      score: 9,
      source: 'symbol',
    });
    // 仅 full 路命中 → source='full'、score=0，url 同样经 buildBrowseUrl
    expect(merged.find((m) => m.name === 'diskWrite')).toEqual({
      name: 'diskWrite',
      kind: 'function',
      path: 'io/d.c',
      line: 1,
      url: buildBrowseUrl({ productSlug: 'surveillance', projectSlug: 'fgv100', path: 'io/d.c', line: 1 }),
      score: 0,
      source: 'full',
    });
  });

  it('排序主键 source：symbol 路全排在 full 路之前（full 的 score 恒 0，不再与符号命中混排）；超出 QA_TOP_SYMBOLS(8) 截断', () => {
    const symbolHits = Array.from({ length: 6 }, (_, i) => sym(`s${i}`, `p${i}.c`, 1, 10 - i));
    const ftsHits = Array.from({ length: 4 }, (_, i) => fts(`f${i}`, `q${i}.c`, 2));
    const merged = mergeSymbolHits(symbolHits, ftsHits, 'surveillance', 'fgv100');

    expect(merged).toHaveLength(8);
    expect(merged.map((m) => m.name)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5', 'f0', 'f1']);
  });

  it('symbol 低分也排在 full 前：泛词场景下模糊符号命中（score 0.5）不被 FTS 命中（score 恒 0）挤占', () => {
    // 结构化精确信号优先于噪声面大的补充路——尤其中文 FTS 只能整段短语匹配，
    // 一刀切 score 降序会让 FTS 命中凭并列的 0 分插进 top 名额稀释符号命中
    const merged = mergeSymbolHits(
      [sym('lowSym', 'libStore/StoreMgr.c', 1, 0.5), sym('midSym', 'libStore/StoreMgr.c', 2, 3)],
      [fts('ftsA', 'goaheadcgi/web/x.js', 1), fts('ftsB', 'goaheadcgi/web/y.js', 2)],
      'surveillance',
      'fgv100',
    );

    expect(merged.map((m) => m.name)).toEqual(['midSym', 'lowSym', 'ftsA', 'ftsB']);
  });

  it('同 source 内部按 score 降序；symbol 路满 QA_TOP_SYMBOLS(8) 个时 full 全部出局（不再凭混排占名额）', () => {
    const symbolHits = Array.from({ length: 9 }, (_, i) => sym(`s${i}`, `p${i}.c`, 1, 9 - i)); // s0=9 … s8=1
    const merged = mergeSymbolHits(symbolHits, [fts('f0', 'q0.c', 2)], 'surveillance', 'fgv100');

    expect(merged).toHaveLength(8);
    expect(merged.every((m) => m.source === 'symbol')).toBe(true);
    expect(merged.map((m) => m.name)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7']);
  });
});

describe('assembleQaContext', () => {
  it('预算充裕：prompt 含历史段、源码段、调用关系段（<符号> ← <调用方> 形态）、README 段，truncated=false', () => {
    const result = assembleQaContext(
      {
        symbols: [hit('picStore_DISK', 'libStore/StorePicMgr.c', 513)],
        sources: [{ path: 'libStore/StorePicMgr.c', line: 513, text: 'int picStore_DISK(void) { return 0; }' }],
        callers: [
          { symbol: 'picStore_DISK', refs: [{ name: 'picStoreFromFile', kind: 'function', path: 'libStore/StorePicMgr.c', line: 583 }] },
        ],
        readme: '# fgv100\n监控前端代码库。',
        history: [
          { role: 'user', content: 'picStore 是干嘛的？' },
          { role: 'assistant', content: '它负责图片存储。' },
        ],
      },
      8192,
    );

    expect(result.truncated).toBe(false);
    expect(result.contextPrompt).toContain('picStore 是干嘛的？');
    expect(result.contextPrompt).toContain('它负责图片存储。');
    expect(result.contextPrompt).toContain('int picStore_DISK(void) { return 0; }');
    expect(result.contextPrompt).toContain('picStore_DISK ← picStoreFromFile(libStore/StorePicMgr.c:583)');
    expect(result.contextPrompt).toContain('# fgv100\n监控前端代码库。');
    // T7 审查 MINOR-2 补测：预算充裕时命中清单段（模型在源码被预算丢弃后仍能看到的锚点）必须在场
    expect(result.contextPrompt).toContain('## 检索命中');
    expect(result.contextPrompt).toContain('- picStore_DISK(function) libStore/StorePicMgr.c:513');
    expect(result.contextPrompt).not.toContain(TRUNCATION_MARK);
  });

  it('预算只够源码：调用关系/README/命中清单被整条丢弃（非半截），truncated=true 且尾部是 TRUNCATION_MARK', () => {
    const srcText = 'A'.repeat(500);
    const sources: ContextSnippet[] = [{ path: 'lib/x.c', line: 1, text: srcText }];
    // 恰好只装得下源码段 + 尾部标记（标记本身也要装得下，与 flattenDiff 同款纪律）
    const budget = ('## 检索到的源码\n### lib/x.c:1\n'.length + srcText.length) + (1 + TRUNCATION_MARK.length);

    const result = assembleQaContext(
      {
        symbols: [hit('picStore_DISK', 'libStore/StorePicMgr.c', 513)],
        sources,
        callers: [{ symbol: 'picStore_DISK', refs: [{ name: 'callerZed', kind: 'function', path: 'lib/y.c', line: 9 }] }],
        readme: 'R'.repeat(300),
        history: [],
      },
      budget,
    );

    expect(result.truncated).toBe(true);
    expect(result.contextPrompt).toContain(srcText);
    expect(result.contextPrompt).not.toContain('callerZed');
    expect(result.contextPrompt).not.toContain('## 调用关系');
    expect(result.contextPrompt).not.toContain('## README');
    expect(result.contextPrompt.endsWith(TRUNCATION_MARK)).toBe(true);
  });

  it('历史段：≤QA_HISTORY_MAX_CHARS 时全部保留；超限从最旧丢弃（保留最新连续段）并置 truncated', () => {
    const small = assembleQaContext(
      {
        symbols: [],
        sources: [],
        callers: [],
        readme: null,
        history: [
          { role: 'user', content: '第一问' },
          { role: 'assistant', content: '第一答' },
        ],
      },
      8192,
    );
    expect(small.truncated).toBe(false);
    expect(small.contextPrompt.startsWith('## 对话历史')).toBe(true);
    expect(small.contextPrompt).toContain('第一问');
    expect(small.contextPrompt).toContain('第一答');

    // 3 轮各约 1k chars，总超 QA_HISTORY_MAX_CHARS(2048) → 最旧的 OLD1 被丢，最新的两轮保留
    const turn = (tag: string) => ({ role: 'user' as const, content: `${tag}${'x'.repeat(1000)}` });
    const over = assembleQaContext(
      { symbols: [], sources: [], callers: [], readme: null, history: [turn('OLD1'), turn('MID2'), turn('NEW3')] },
      8192,
    );
    expect(over.contextPrompt).toContain('NEW3');
    expect(over.contextPrompt).toContain('MID2');
    expect(over.contextPrompt).not.toContain('OLD1');
    expect(over.truncated).toBe(true);
  });

  it('readme 为 null → 无 README 段、正常产出；全空输入 → 空 prompt 且不误报截断（README >1k 由调用方截好传入）', () => {
    const withSource = assembleQaContext(
      {
        symbols: [],
        sources: [{ path: 'lib/x.c', line: 1, text: 'int x;' }],
        callers: [],
        readme: null,
        history: [],
      },
      8192,
    );
    expect(withSource.contextPrompt).toContain('int x;');
    expect(withSource.contextPrompt).not.toContain('## README');
    expect(withSource.truncated).toBe(false);

    const empty = assembleQaContext({ symbols: [], sources: [], callers: [], readme: null, history: [] }, 8192);
    expect(empty.contextPrompt).toBe('');
    expect(empty.truncated).toBe(false);
  });
});
