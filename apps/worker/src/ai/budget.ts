import type { ContextSnippet, DiffFile } from '@kb/shared';

/** 截断标记。用户 prompt 里出现它就是「上下文不全，别对没看到的部分下判断」的可见信号 */
export const TRUNCATION_MARK = '…（已截断）';

/** 预算单位是 UTF-16 code unit（`String.length`）：这里只求「量级可控」，不追求 token 精确 */
const size = (text: string): number => text.length;

/**
 * 按预算裁剪源码片段，返回 `{ picked, dropped }`。
 *
 * **不重排、不按内容挑**：只按调用方给的顺序保序取到装不下为止。优先级
 * （变更符号 → 调用方 → 其余相关）是**调用方的职责**——只有它知道谁是变更符号、
 * 谁是调用方（那些信息在 `CommitImpact` 里）。本函数若自作主张排序，就会在
 * 「同优先级内部」引入一份看不见的顺序假设。
 *
 * **不做半条截断**：半段源码比没有更危险（模型会把残缺的函数读成「就这样」），
 * 所以单条装不下时直接丢它，继续试后面的条目。
 */
export function pickContext(snippets: ContextSnippet[], budgetChars: number): { picked: ContextSnippet[]; dropped: number } {
  const picked: ContextSnippet[] = [];
  let used = 0;
  for (const s of snippets) {
    const cost = size(s.text);
    if (used + cost > budgetChars) continue;
    used += cost;
    picked.push(s);
  }
  return { picked, dropped: snippets.length - picked.length };
}

/** 一个 hunk 头（`@@ -o[,n] +p[,m] @@`）。行数省略时 svn 的口径是 1 */
function hunkHeader(f: DiffFile, h: DiffFile['hunks'][number]): string {
  return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
}

/**
 * 把结构化 diff 摊成发给 LLM 的纯文本：`Index: <path>` 头 + 每个 hunk 的头与其行。
 *
 * 行前缀（`+`/`-`/空格）**原样保留**——它们是模型判断「加了什么、删了什么」的唯一依据。
 * 文件头与 hunk 头**恒为整行**：超预算时宁可少给一个 hunk，也不让 `@@ -513,2 +` 这种
 * 半截头进 prompt（模型会照着一个不存在的区间编行号）。
 *
 * 截断语义：一旦某行装不下，**整个后续全部丢弃**并追加 `TRUNCATION_MARK`
 * （不是「跳过大行继续塞后面的小行」——那会让模型看到两段不相邻的代码却以为它们是连续的）。
 */
export function flattenDiff(files: DiffFile[], budgetChars: number): string {
  const parts: string[] = [];
  let used = 0;
  let truncated = false;

  /** 整段（或整行）放得下才收：保证不会切出半个 hunk 头/半个文件头 */
  const push = (text: string): boolean => {
    const cost = size(text) + (parts.length > 0 ? 1 : 0); // +1 = 换行分隔
    if (used + cost > budgetChars) return false;
    used += cost;
    parts.push(text);
    return true;
  };

  outer: for (const f of files) {
    if (!push(`Index: ${f.path}`)) {
      truncated = true;
      break;
    }
    for (const h of f.hunks) {
      if (!push(hunkHeader(f, h))) {
        truncated = true;
        break outer;
      }
      for (const line of h.lines) {
        if (!push(`${line.t}${line.s}`)) {
          truncated = true;
          break outer;
        }
      }
    }
  }

  if (!truncated) return parts.join('\n');
  // 标记本身也要装得下：装不下就退回不带标记的截断结果（宁可少个标记，不可越预算）
  const withMark = [...parts, TRUNCATION_MARK].join('\n');
  return size(withMark) <= budgetChars ? withMark : parts.join('\n');
}

/**
 * 影响面摘要：`<变更符号> ← <调用方>` 的文本表，供 prompt 的「影响面」段落。
 *
 * 只输出路径/行号/符号名，**不含**源码（源码由 `contextProvider` 取回，走 `pickContext` 的预算）。
 * `level='unavailable'` 或空 files → 空串：让 prompt 里那段显示为「（无影响面信息）」，
 * 而不是一段看起来像「这个提交没有影响任何符号」的空表。
 */
export function formatImpact(impact: import('@kb/shared').CommitImpact): string {
  const lines: string[] = [];
  for (const f of impact.files) {
    for (const s of f.symbols) {
      const callers = f.callers
        .filter((c) => c.name !== s.name)
        .map((c) => `${c.name}(${c.path}:${c.line})`);
      const suffix = callers.length > 0 ? ` ← ${callers.join(', ')}` : ' ← （未取到调用方）';
      lines.push(`${s.name}(${s.path}:${s.line})${suffix}`);
    }
    // 文件级降级/空符号的文件也要留痕：否则 prompt 里会显得这次提交没碰过这个文件
    if (f.symbols.length === 0) lines.push(`${f.path}（未命中符号${f.reason ? `：${f.reason}` : ''}）`);
  }
  return lines.join('\n');
}
