import type { QaCitation } from '@kb/shared';

/**
 * §5.3 引用锚点校验——句级 hold-back 流式纯状态机（无 IO），唯一调用方是 qa.service（T9）。
 * 保守语义：句内任一锚点标记无法定位到已知符号集 → 整句剥离不输出（宁缺毋编）；
 * 句内无标记 → 原样放行——校验只对「显式声称的符号引用」生效，模型漏写标记不判失败。
 */

/** 句级裁决产物：stripped=true 时 text 为空串、citations 为空、strippedSymbols 列出未定位符号 */
export interface GuardSentence {
  text: string;
  citations: QaCitation[];
  stripped: boolean;
  strippedSymbols: string[];
}

/** 生产实现 = 检索命中集（含 callers 名）的 name→{url,line} 映射，由 T9 构造传入 */
export type CitationResolver = (symbol: string) => QaCitation | null;

/**
 * 句边界字符集（§5.3 原文集合）：中文句号、叹号、问号 + 英文叹号、问号、句点
 * + 中英分号 + 换行。逐 UTF-16 码元判断（集合内全是单码元字符）。
 */
const SENTENCE_BOUNDARIES: ReadonlySet<string> = new Set(['。', '！', '？', '!', '?', '.', '；', ';', '\n']);

/**
 * 锚点标记提取：双方括号包裹的非嵌套、非空内容，全文匹配。
 * 正则正文只写在这一行代码里——任何注释都只描述语义、不内联正文
 * （块注释提前闭合陷阱，见计划全局约束）。
 */
const MARK_RE = /\[\[([^\[\]]+)\]\]/g;

/** 句级引用校验状态机：push 缓冲至句边界成句裁决，flush 放行尾句残余 */
export class CitationGuard {
  private buf = '';

  constructor(
    private readonly known: Set<string>,
    private readonly resolve: CitationResolver,
  ) {}

  /**
   * 喂 delta；缓冲至句边界成句后返回 0..n 个结果——一个 delta 落多句则逐一产出，
   * 无边界残余留在缓冲等下一个 delta（跨 delta 的句子因此拼成一句处理）。
   */
  push(delta: string): GuardSentence[] {
    this.buf += delta;
    const out: GuardSentence[] = [];
    let start = 0;
    for (let i = 0; i < this.buf.length; i++) {
      if (SENTENCE_BOUNDARIES.has(this.buf[i])) {
        out.push(this.emitSentence(this.buf.slice(start, i + 1)));
        start = i + 1;
      }
    }
    this.buf = this.buf.slice(start);
    return out;
  }

  /** 流结束：残余缓冲成句处理（无句尾标点也放行）；缓冲已空返回空数组 */
  flush(): GuardSentence[] {
    const rest = this.buf;
    this.buf = '';
    if (rest.length === 0) return [];
    return [this.emitSentence(rest)];
  }

  /**
   * 单句裁决：无标记原样输出（连接句不需锚点）；有标记则逐个查已知集并取定位，
   * 任一无法定位 → 整句剥离，strippedSymbols 只含未定位者（按出现顺序）；
   * 全部定位 → 输出标记替换为空的文本，citations 逐个由 resolve 产出。
   */
  private emitSentence(sentence: string): GuardSentence {
    const symbols = [...sentence.matchAll(MARK_RE)].map((m) => m[1]);
    if (symbols.length === 0) {
      return { text: sentence, citations: [], stripped: false, strippedSymbols: [] };
    }
    const citations: QaCitation[] = [];
    const missing: string[] = [];
    for (const symbol of symbols) {
      const hit = this.known.has(symbol) ? this.resolve(symbol) : null;
      if (hit === null) {
        missing.push(symbol);
      } else {
        citations.push(hit);
      }
    }
    if (missing.length > 0) {
      return { text: '', citations: [], stripped: true, strippedSymbols: missing };
    }
    return { text: sentence.replace(MARK_RE, ''), citations, stripped: false, strippedSymbols: [] };
  }
}
