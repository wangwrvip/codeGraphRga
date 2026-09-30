import type { CommitImpact, ContextSnippet, DiffFile } from '@kb/shared';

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
 *
 * **两个身份判据都按 (name,path,line)，不是按 name**（T21 D3）：索引里同名不同文件是两个真实节点
 * （FGV100 实测：`liveDataTransferThread` 同时存在于 `sip_new/` 与 `sip_shareMeory/`），
 * 只比 name 会把「别处同名节点」一起误滤掉。`compute.ts` 的 `collectCallers` 用同一套判据。
 *
 * **预算 `budgetChars`**（N2）：`commits.impact` 的 callers 是**文件级**的平铺列表，而这里逐符号
 * 输出，于是同一份列表被重印 symbols 次——r4155 实测 617 条 caller 被印成 5,118 次、单段
 * 296,680 字符（`claude-headless` 把整段 prompt 当单条 argv，超过 `MAX_ARG_STRLEN` 直接 E2BIG）。
 * 预算的三条纪律：
 *
 * 1. **绝不越预算**：每行都按「带换行」计费，宁可少一条也不超（与 `flattenDiff` 同一条纪律）；
 * 2. **整条粒度**：调用方条目要么完整印出，要么不印（半条 `c0(b.c` 比没有更坏）；调用方列表被截
 *    就地在行尾补 `TRUNCATION_MARK`——「还有调用方没印」必须说得出口；
 * 3. **先保符号行，再把富余按行序分给调用方**：每个后续符号行都预留它的最低成本（裸行 + 标记），
 *    余下的才给当前行的调用方。**不照搬 `flattenDiff` 的「首行装不下就整段丢弃」**：影响面是
 *    一张**互不相邻的行列表**（没有「两段代码看起来连续」的错觉），而 r4155 的首行就有 5,000 字符，
 *    整段丢弃会让影响面**信息归零**（实测数据见 T21 报告）。所以预算越小越像「变更符号清单」，
 *    预算越大越像「符号 + 调用方」——降级是渐变的，不是开关。
 */
export function formatImpact(impact: CommitImpact, budgetChars: number): string {
  const rows = impactRows(impact);
  if (rows.length === 0) return '';

  // 每行的最低成本（不含换行）：装不下它，后面的行更装不下——行序即优先级
  const minText = rows.map(rowMinText);
  // suffix[i] = 第 i 行起「每行都按带换行计」的最低总成本
  const suffix = new Array<number>(rows.length + 1).fill(0);
  for (let i = rows.length - 1; i >= 0; i--) suffix[i] = suffix[i + 1] + minText[i] + 1;

  const out: string[] = [];
  let used = 0;
  let dropped = false;
  for (let i = 0; i < rows.length; i++) {
    const sep = out.length > 0 ? 1 : 0;
    // 尾部标记的位子先留出来：「还有符号行没显示」这句话必须说得出口
    if (used + sep + minText[i] + 1 + TAIL_COST > budgetChars) {
      dropped = true;
      break;
    }
    // 本行可用的字符上限 = 预算 − 后面每一行的最低成本 − 已用；富余按行序优先给当前行
    const allowance = Math.max(minText[i], budgetChars - suffix[i + 1] - used - sep - TAIL_COST);
    const row = rows[i];
    const text = row.kind === 'file' ? row.text : renderSymbolRow(row, allowance);
    out.push(text);
    used += sep + size(text);
  }

  if (!dropped) return out.join('\n');
  const head = out.join('\n');
  const withMark = out.length === 0 ? TRUNCATION_MARK : `${head}\n${TRUNCATION_MARK}`;
  // 标记本身也要装得下：装不下就退回不带标记的结果（与 flattenDiff 同款取舍）
  return size(withMark) <= budgetChars ? withMark : head;
}

/** 影响面摘要的一行：符号行带调用方列，文件级降级的行是固定文本 */
type ImpactRow = { kind: 'symbol'; prefix: string; callers: string[] } | { kind: 'file'; text: string };

/** `name(path:line)` 的身份键（与 `compute.ts` 的 `keyOf` 同一套语义） */
const keyOf = (name: string, path: string, line: number): string => JSON.stringify([name, path, line]);

/** 调用方列与符号之间的分隔 */
const ARROW = ' ← ';
/** 「这个符号没取到调用方」——与「被预算截断」是两件事，必须有各自的说法 */
const NO_CALLERS = '（未取到调用方）';
/** 尾部标记单独成行的开销：换行 + 标记 */
const TAIL_COST = TRUNCATION_MARK.length + 1;

function impactRows(impact: CommitImpact): ImpactRow[] {
  const rows: ImpactRow[] = [];
  for (const f of impact.files) {
    for (const s of f.symbols) {
      const self = keyOf(s.name, s.path, s.line);
      const callers = f.callers
        .filter((c) => keyOf(c.name, c.path, c.line) !== self)
        .map((c) => `${c.name}(${c.path}:${c.line})`);
      rows.push({ kind: 'symbol', prefix: `${s.name}(${s.path}:${s.line})`, callers });
    }
    // 文件级降级/空符号的文件也要留痕：否则 prompt 里会显得这次提交没碰过这个文件
    if (f.symbols.length === 0) rows.push({ kind: 'file', text: `${f.path}（未命中符号${f.reason ? `：${f.reason}` : ''}）` });
  }
  return rows;
}

/** 一行的最低成本：任何合法渲染都不会比它更短（预算预留按它算） */
function rowMinText(row: ImpactRow): number {
  if (row.kind === 'file') return size(row.text);
  const head = size(row.prefix) + ARROW.length;
  return row.callers.length === 0 ? head + NO_CALLERS.length : head + TRUNCATION_MARK.length;
}

/**
 * 渲染一个符号行：`<符号> ← <调用方 1>, <调用方 2>, …（已截断）`。
 * 逐条累加、**预留行尾标记的位子**，所以返回的字符串（含标记）一定 ≤ `maxChars`。
 */
function renderSymbolRow(row: { prefix: string; callers: string[] }, maxChars: number): string {
  const head = `${row.prefix}${ARROW}`;
  if (row.callers.length === 0) return `${head}${NO_CALLERS}`;

  const markSuffix = `, ${TRUNCATION_MARK}`;
  let text = head;
  for (const c of row.callers) {
    const piece = text === head ? c : `, ${c}`;
    // 这里就把标记的位子留出来（而不是截断后再补，那时可能已经没地方写）
    if (size(text) + size(piece) + size(markSuffix) > maxChars) {
      return text === head ? `${head}${TRUNCATION_MARK}` : `${text}${markSuffix}`;
    }
    text += piece;
  }
  return text;
}

// —— ai-review-batching：大提交分批装箱（design §3）——

/**
 * 单个文件摊平后的成本（UTF-16 字符）：`flattenDiff([file], Infinity).length + 1`
 * （+1 = 文件间换行分隔），与 flattenDiff 的 push 成本模型（文本长 + 分隔 1）同源。
 * 编排层用 Σ diffFileCost 与 budgetChars 比较决定「是否进分批」。
 */
export function diffFileCost(file: DiffFile): number {
  return flattenDiff([file], Infinity).length + 1;
}

/**
 * 按文件路径排序的贪心装箱（design §3）：
 * 1. 排序：path 字典序（JS 默认字符串比较即 code unit 序，确定性；同目录文件天然相邻
 *    ⇒ 同批，保住头文件+实现文件的跨文件推理上下文）；
 * 2. 贪心：当前批 `used + cost ≤ budgetChars` 则装入，否则封批开新批；
 * 3. 单文件超预算：`current` 为空时无条件装入（独占一批；批内由引擎侧
 *    `flattenDiff(batch, budget)` 兜底截断并带 TRUNCATION_MARK——「被截断地看了」
 *    ≠「未覆盖」，不进 uncovered，调用方另记 oversized）；
 * 4. 批数上限：超出 maxBatches 时保留字典序前 maxBatches 批，尾部文件路径进
 *    uncovered（确定可复现、页面明示，静默丢弃被禁止）。
 *
 * 不变式：Σ diffFileCost ≤ budgetChars ⇒ flattenDiff(files, budgetChars) 无 TRUNCATION_MARK
 * （单测钉住）——所以编排层「总量不超阈值走单次路径」的分流判据与本函数的装箱粒度天然一致。
 */
export function splitIntoBatches(
  files: DiffFile[],
  budgetChars: number,
  maxBatches: number,
): { batches: DiffFile[][]; uncovered: string[] } {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const batches: DiffFile[][] = [];
  let current: DiffFile[] = [];
  let used = 0;
  for (const f of sorted) {
    const cost = diffFileCost(f);
    // current 为空时无条件装入：单文件超预算独占一批（避免空批/死循环），下一文件必然封批
    if (current.length > 0 && used + cost > budgetChars) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(f);
    used += cost;
  }
  if (current.length > 0) batches.push(current);
  if (batches.length <= maxBatches) return { batches, uncovered: [] };
  // 尾部批内的路径摊平输出（批间与批内都保持字典序）
  const uncovered = batches.slice(maxBatches).flatMap((b) => b.map((f) => f.path));
  return { batches: batches.slice(0, maxBatches), uncovered };
}
