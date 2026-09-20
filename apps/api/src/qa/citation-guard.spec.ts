import { describe, expect, it } from 'vitest';
import type { QaCitation } from '@kb/shared';
import { CitationGuard } from './citation-guard';

/**
 * §5.3 引用锚点校验句级状态机。三条语义边界：
 * 1. 保守剥离：句内任一标记未命中已知符号集 → 整句不输出（宁缺毋编）；
 * 2. 连接句不需锚点：句内无标记 → 原样放行（模型漏写标记不判失败）；
 * 3. 缓冲语义：push 只在句边界成句，残余留缓冲，flush 放行尾句。
 */

/** 构造一个以 name→(url,line) 映射为已知集的守卫：生产侧 same 形态（T9 的 resolve 即此映射） */
function makeGuard(known: Record<string, { url: string; line: number }>): CitationGuard {
  const keys = new Set(Object.keys(known));
  const resolve = (symbol: string): QaCitation | null => {
    const hit = known[symbol];
    return hit ? { symbol, url: hit.url, line: hit.line } : null;
  };
  return new CitationGuard(keys, resolve);
}

describe('CitationGuard', () => {
  it("句内 [[knownSymbol]] 命中 → text 不含双方括号标记，citations 含 {symbol,url,line}", () => {
    const guard = makeGuard({ picStore: { url: 'http://browse/x#L3', line: 3 } });
    const out = guard.push('调用了 [[picStore]] 完成采集。');
    expect(out).toHaveLength(1);
    expect(out[0].stripped).toBe(false);
    expect(out[0].text).not.toContain('[[');
    expect(out[0].text).not.toContain(']]');
    expect(out[0].text).toContain('调用了');
    expect(out[0].text).toContain('完成采集');
    expect(out[0].citations).toEqual([{ symbol: 'picStore', url: 'http://browse/x#L3', line: 3 }]);
    expect(out[0].strippedSymbols).toEqual([]);
  });

  it('句内标记未命中已知集 → stripped=true、text 为空、strippedSymbols 只含未命中符号', () => {
    const guard = makeGuard({ picStore: { url: 'http://browse/x#L3', line: 3 } });
    const out = guard.push('参考 [[unknownSym]] 的实现。');
    expect(out).toHaveLength(1);
    expect(out[0].stripped).toBe(true);
    expect(out[0].text).toBe('');
    expect(out[0].strippedSymbols).toEqual(['unknownSym']);
    expect(out[0].citations).toEqual([]);
  });

  it('句内无标记 → 原样输出（连接句不需锚点），stripped=false', () => {
    const guard = makeGuard({});
    const out = guard.push('这句话没有任何标记。');
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      text: '这句话没有任何标记。',
      citations: [],
      stripped: false,
      strippedSymbols: [],
    });
  });

  it("跨 delta 的句子：'picStore[[x' + ']] 被调用。' 两个 push 拼成一句处理（缓冲正确）", () => {
    const guard = makeGuard({ x: { url: 'http://browse/y#L7', line: 7 } });
    expect(guard.push('picStore[[x')).toEqual([]);
    const out = guard.push(']] 被调用。');
    expect(out).toHaveLength(1);
    expect(out[0].stripped).toBe(false);
    expect(out[0].text).toBe('picStore 被调用。');
    expect(out[0].citations).toEqual([{ symbol: 'x', url: 'http://browse/y#L7', line: 7 }]);
  });

  it('一句含两个标记：一命中一未命中 → 整句剥离（保守语义），strippedSymbols 只含未命中者', () => {
    const guard = makeGuard({ knownA: { url: 'http://browse/a#L1', line: 1 } });
    const out = guard.push('先看 [[knownA]] 再对照 [[ghostSym]]。');
    expect(out).toHaveLength(1);
    expect(out[0].stripped).toBe(true);
    expect(out[0].text).toBe('');
    expect(out[0].strippedSymbols).toEqual(['ghostSym']);
    expect(out[0].citations).toEqual([]);
  });

  it("flush：流结束残余 '没有句尾标点的尾句' 成句放行（无标记原样），且缓冲清空后二次 flush 为空", () => {
    const guard = makeGuard({});
    expect(guard.push('没有句尾标点的尾句')).toEqual([]);
    const out = guard.flush();
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe('没有句尾标点的尾句');
    expect(out[0].stripped).toBe(false);
    expect(guard.flush()).toEqual([]);
  });

  it("中文句边界 '。' 与换行 '\\n' 都触发成句：一个 push 内多句逐一产出，无边界残余留缓冲", () => {
    const guard = makeGuard({});
    const out = guard.push('第一句。第二句\n第三句还在缓冲');
    expect(out).toHaveLength(2);
    expect(out[0].text).toBe('第一句。');
    expect(out[1].text).toBe('第二句\n');
    const tail = guard.flush();
    expect(tail).toHaveLength(1);
    expect(tail[0].text).toBe('第三句还在缓冲');
  });

  // T8 审查 MINOR-1 补测：known 命中但 resolve 返回 null（生产侧= callers 名在 known 集
  // 却不在命中定位映射里）→ 语义上仍无法给出定位，整句剥离且 strippedSymbols 含该符号
  it('known 命中但 resolve 返回 null → 整句剥离，strippedSymbols 含该符号', () => {
    const guard = new CitationGuard(new Set(['callerOnly']), () => null);
    const out = guard.push('它被 [[callerOnly]] 调用。');
    expect(out).toHaveLength(1);
    expect(out[0].stripped).toBe(true);
    expect(out[0].text).toBe('');
    expect(out[0].citations).toEqual([]);
    expect(out[0].strippedSymbols).toEqual(['callerOnly']);
  });
});
