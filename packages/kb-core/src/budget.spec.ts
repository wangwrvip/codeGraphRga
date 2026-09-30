import { describe, expect, it } from 'vitest';
import type { DiffFile } from '@kb/shared';
import type { ContextSnippet } from '@kb/shared';
import type { CommitImpact, ImpactFile, ImpactSymbol } from '@kb/shared';
import { TRUNCATION_MARK, flattenDiff, formatImpact, pickContext, diffFileCost, splitIntoBatches } from './budget';

/**
 * 两个纯函数各有真值断言：
 * - `pickContext` 的返回值本身（保留谁）就是可断言对象，不看「调用过什么」；
 * - `flattenDiff` 输出的是要发给 LLM 的纯文本，逐字断言前缀/后缀与截断标记即可。
 * 超预算场景一律用**可数**的固定长度行，避免「碰巧过/不过预算」的脆断言。
 */

/** 造 diff 文件：hunks 需 oldStart/oldLines 占位，参与断言的是 newStart/newLines 与 lines */
const diffFile = (path: string, hunks: Array<{ newStart: number; lines: Array<{ t: '+' | '-' | ' '; s: string }> }>): DiffFile => ({
  path,
  additions: hunks.reduce((n, h) => n + h.lines.filter((l) => l.t === '+').length, 0),
  deletions: hunks.reduce((n, h) => n + h.lines.filter((l) => l.t === '-').length, 0),
  hunks: hunks.map((h) => ({
    oldStart: h.newStart,
    oldLines: h.lines.length,
    newStart: h.newStart,
    newLines: h.lines.length,
    lines: h.lines,
  })),
});

const snippet = (path: string, line: number, text: string): ContextSnippet => ({ path, line, text });

describe('pickContext', () => {
  it('预算充裕 → 全部 picked、dropped=0，且保持输入顺序', () => {
    const snippets = [snippet('a.c', 10, 'AAAA'), snippet('b.c', 20, 'BBBB'), snippet('c.c', 30, 'CCCC')];

    const result = pickContext(snippets, 100);

    expect(result.picked).toEqual(snippets);
    expect(result.dropped).toBe(0);
  });

  it('预算只够前两条 → 保序截断，dropped 计数正确', () => {
    const snippets = [snippet('a.c', 10, 'AAAA'), snippet('b.c', 20, 'BBBB'), snippet('c.c', 30, 'CCCC')];

    const result = pickContext(snippets, 8);

    expect(result.picked).toEqual([snippet('a.c', 10, 'AAAA'), snippet('b.c', 20, 'BBBB')]);
    expect(result.dropped).toBe(1);
  });

  it('单条就超预算 → picked 为空、全部计入 dropped（不做半条截断）', () => {
    const snippets = [snippet('a.c', 10, 'AAAAAAAAAA')];

    const result = pickContext(snippets, 3);

    expect(result.picked).toEqual([]);
    expect(result.dropped).toBe(1);
  });

  it('空输入 → picked=[] 且 dropped=0', () => {
    expect(pickContext([], 100)).toEqual({ picked: [], dropped: 0 });
  });

  it('必须放在前头的条目（调用方优先）：预算只够一条时留下的是排在首位的那条', () => {
    // pickContext 只保序、不重排——排序是调用方的职责（见 llm-rag.reviewer 的浮出逻辑）。
    // 本用例钉住「不得自作主张重排」这条边界。
    const caller = snippet('caller.c', 1, 'XX');
    const changed = snippet('changed.c', 9, 'YYYY');

    const result = pickContext([caller, changed], 2);

    expect(result.picked).toEqual([caller]);
    expect(result.dropped).toBe(1);
  });
});

describe('flattenDiff', () => {
  const twoFiles: DiffFile[] = [
    diffFile('libStore/StorePicMgr.c', [
      { newStart: 513, lines: [{ t: ' ', s: 'int a;' }, { t: '-', s: 'old;' }, { t: '+', s: 'new;' }] },
      { newStart: 600, lines: [{ t: '+', s: 'added;' }] },
    ]),
    diffFile('libStore/diskManager.c', [{ newStart: 12, lines: [{ t: '+', s: 'x();' }] }]),
  ];

  it('多文件多 hunk → 含 Index 头与 @@ 头，行前缀与正文逐字保留', () => {
    const text = flattenDiff(twoFiles, 100_000);

    expect(text).toContain('Index: libStore/StorePicMgr.c');
    expect(text).toContain('Index: libStore/diskManager.c');
    expect(text).toContain('@@ -513,3 +513,3 @@');
    expect(text).toContain('@@ -600,1 +600,1 @@');
    expect(text).toContain('@@ -12,1 +12,1 @@');
    // 前缀是真实的 diff 前缀：'-' 行与 '+' 行不得被抹平
    expect(text).toContain('-old;');
    expect(text).toContain('+new;');
    // 两个文件都在，且第一个文件的两个 hunk 都在第二个文件之前
    expect(text.indexOf('Index: libStore/diskManager.c')).toBeGreaterThan(text.indexOf('@@ -600,1 +600,1 @@'));
  });

  it('空 diff → 空串', () => {
    expect(flattenDiff([], 100_000)).toBe('');
  });

  it('预算充裕时不出现截断标记', () => {
    expect(flattenDiff(twoFiles, 100_000)).not.toContain('已截断');
  });

  it('超预算 → 尾部插入「…（已截断）」，且截断后保留整行、不出现半个 hunk 头', () => {
    // 预算取到足以装下文件头 + 第一个 hunk 头 + 首行，但装不下整份/整行加标记
    const text = flattenDiff(twoFiles, 76);

    expect(text).toContain('…（已截断）');
    expect(text.length).toBeLessThanOrEqual(76);
    // 不截出半个 hunk 头：末尾的 hunk 头要么完整要么不存在
    for (const line of text.split('\n')) {
      if (line.includes('@@')) expect(line).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@$/);
    }
    // 保留文件头：第一个文件仍在
    expect(text).toContain('Index: libStore/StorePicMgr.c');
  });

  it('只剩文件头的位置截断：不回退塞进 hunk 头（宁可只留头，也不留空壳 hunk）', () => {
    // 预算够装「Index: a.c」+ 标记，但不够再装一个 hunk 头（26 字符）
    const files = [diffFile('a.c', [{ newStart: 1, lines: [{ t: '+', s: 'x'.repeat(200) }] }])];

    const text = flattenDiff(files, 20);

    expect(text).toBe(`Index: a.c\n…（已截断）`);
    expect(text).not.toContain('@@');
  });

  it('截断标记装不下时退回不带标记的结果：绝不越预算', () => {
    const files = [diffFile('a.c', [{ newStart: 1, lines: [{ t: '+', s: 'x'.repeat(200) }] }])];

    const text = flattenDiff(files, 13);

    expect(text).toBe('Index: a.c');
  });
});

/**
 * `formatImpact` 的两组用例，对应 T21 实测的两个缺陷（同一「影响面归属」根因）：
 *
 * - **D3**：自指剔除只比 `name` ⇒ 同名不同文件的节点被误剔、真正的自身留成「调用方」；
 * - **N2**：每个变更符号都重印整份**文件级** caller 列表 ⇒ 提示词规模是 Σ(symbols×callers)
 *   （r4155 实测：617 条 caller 被印成 5,118 次、单段 296,680 字符）。
 *
 * 预算断言一律用**可数**的定长条目，避免「碰巧过/不过预算」的脆断言。
 */
const sym = (name: string, path: string, line: number): ImpactSymbol => ({ name, path, line, kind: 'function', url: `u/${name}` });
const impactFile = (path: string, symbols: ImpactSymbol[], callers: ImpactSymbol[]): ImpactFile => ({
  path,
  level: 'symbol',
  symbols,
  callers,
});
const impactOf = (files: ImpactFile[]): CommitImpact => ({ level: 'symbol', computed_at: '2026-09-19T00:00:00.000Z', files });

/** 定长条目：`c00(p.c:1)` 这类，便于手算预算 */
const callers = (n: number, path = 'b.c'): ImpactSymbol[] =>
  Array.from({ length: n }, (_, i) => sym(`c${String(i).padStart(2, '0')}`, path, i + 1));

describe('formatImpact：行内容（变更符号 ← 调用方）', () => {
  it('预算充裕 → 逐行原样，不带截断标记', () => {
    const impact = impactOf([impactFile('a.c', [sym('s1', 'a.c', 10)], [sym('c1', 'b.c', 1), sym('c2', 'b.c', 2)])]);

    const text = formatImpact(impact, 100_000);

    expect(text).toBe('s1(a.c:10) ← c1(b.c:1), c2(b.c:2)');
    expect(text).not.toContain(TRUNCATION_MARK);
  });

  it('符号没有任何调用方 → 「（未取到调用方）」，与「被预算截断」区分开', () => {
    const impact = impactOf([impactFile('a.c', [sym('s1', 'a.c', 10)], [])]);

    expect(formatImpact(impact, 100_000)).toBe('s1(a.c:10) ← （未取到调用方）');
  });

  it('文件级降级（symbols 为空）仍逐文件留痕，且不带调用方列', () => {
    const impact = impactOf([{ path: 'gen/x.c', level: 'file', symbols: [], callers: [], reason: '文件级降级' }]);

    expect(formatImpact(impact, 100_000)).toBe('gen/x.c（未命中符号：文件级降级）');
  });

  it('unavailable / 空 files → 空串（调用方据此显示「（无影响面信息）」）', () => {
    expect(formatImpact(impactOf([]), 100_000)).toBe('');
  });

  it('自指按 (name,path,line) 剔除；同名不同文件的节点必须保留（与 compute 同一套身份判据）', () => {
    // T21 实测形态：CLI 把 name 解析到 sip_new 那个节点（affected[0]），被查符号其实在 sip_shareMeory
    const SELF = 'sip_shareMeory/code/Datatransferforsip/dataInterface.cpp';
    const TWIN = 'sip_new/code/Datatransferforsip/dataInterface.cpp';
    const impact = impactOf([
      impactFile(SELF, [sym('liveDataTransferThread', SELF, 108)], [
        sym('liveDataTransferThread', TWIN, 113), // 别处同名（不同文件）——只比 name 会把它一起误滤掉
        sym('liveDataTransferThread', SELF, 108), // 真自身
      ]),
    ]);

    expect(formatImpact(impact, 100_000)).toBe(
      `liveDataTransferThread(${SELF}:108) ← liveDataTransferThread(${TWIN}:113)`,
    );
  });
});

describe('formatImpact：预算（N2 的 Σ 膨胀必须有闸）', () => {
  /** r4155 的真实形态：一个文件的 64 个变更符号，每个都重印同一份 85 条 caller */
  const n2Impact = impactOf([impactFile('a.c', Array.from({ length: 64 }, (_, i) => sym(`sym${i}`, 'a.c', i + 1)), callers(85))]);
  const n2SymbolRow = /^sym\d+\(a\.c:\d+\)/;

  it('无预算时输出规模 ∝ 符号数 × 每符号重印的 caller 数（N2 的 Σ 膨胀本身）', () => {
    // r4155 实测：617 条 caller 被印成 5,118 次、单段 296,680 字符。这里用可数夹具钉住同一性质：
    // 符号数 ×8 ⇒ 输出也 ≈ ×8，因为**每个符号都把同一份文件级 caller 列表整份重印一遍**。
    const few = impactOf([impactFile('a.c', Array.from({ length: 8 }, (_, i) => sym(`sym${i}`, 'a.c', i + 1)), callers(85))]);

    const unbounded = (i: CommitImpact): number => formatImpact(i, 1_000_000).length;

    expect(unbounded(n2Impact) / unbounded(few)).toBeGreaterThan(7);
  });

  it('预算不足时符号行优先保住：不因首行太长而整段归零（本夹具短名，64 行全在）', () => {
    const text = formatImpact(n2Impact, 4096);

    const rows = text.split('\n').filter((l) => n2SymbolRow.test(l));
    // 逐符号重印整份 caller 列表 ⇒ 首行就有 4,000+ 字符；「装不下就整段丢弃」的实现这里会是 0 行。
    // 注意本夹具用的是短名字/短路径 ⇒ 64 行都进得来；真实 r4155 的长路径下是 56/64（见下一条）。
    expect(rows).toHaveLength(64);
    expect(text).toContain(TRUNCATION_MARK);
  });

  it('真实 r4155 的长路径形态：4096 下只剩符号行（调用方整列丢失），8192 才给得出调用方', () => {
    // 夹具用 r4155 的真实路径量级（产品内路径 50-60 字符），名字与条目长度也照实做
    const SELF_DIR = 'sip_shareMeory/code/Datatransferforsip';
    const realImpact = impactOf([
      impactFile(
        `${SELF_DIR}/dataInterface.cpp`,
        Array.from({ length: 64 }, (_, i) => sym(`liveDataTransferThread${i}`, `${SELF_DIR}/dataInterface.cpp`, 108 + i)),
        Array.from({ length: 85 }, (_, i) => sym(`handleSipDataTransfer${i}`, 'NVR_UI/nvr100/qt_init/common/diskManager.c', 12 + i)),
      ),
    ]);
    const rowsOf = (b: number): string[] => formatImpact(realImpact, b).split('\n');
    const symbolRows = (b: number): number => rowsOf(b).filter((l) => l.startsWith('liveDataTransferThread')).length;
    const callerEntries = (b: number): number => (formatImpact(realImpact, b).match(/handleSipDataTransfer\d+\(/g) ?? []).length;

    // 4096：符号行仍在（绝不是 0），但**调用方一条都印不出来** —— 这正是默认值取 8192 的理由
    expect(symbolRows(4096)).toBeGreaterThan(40);
    expect(callerEntries(4096)).toBe(0);
    // 8192：64 个符号一个不少，且调用方列有内容
    expect(symbolRows(8192)).toBe(64);
    expect(callerEntries(8192)).toBeGreaterThan(0);
    for (const b of [4096, 8192]) expect(formatImpact(realImpact, b).length).toBeLessThanOrEqual(b);
  });

  it('多个预算档位扫描：输出严格不超预算', () => {
    for (const budget of [0, 1, 6, 20, 23, 64, 200, 1000, 4096, 100_000]) {
      expect(formatImpact(n2Impact, budget).length).toBeLessThanOrEqual(budget);
    }
  });

  it('预算只够一行 → 至少留下一个变更符号（绝不整段归零）；连标记都装不下 → 空串', () => {
    expect(formatImpact(n2Impact, 30)).toContain('sym0(a.c:1)');
    expect(formatImpact(n2Impact, 6)).toBe(TRUNCATION_MARK);
    expect(formatImpact(n2Impact, 5)).toBe('');
  });

  it('绝不切出半条调用方条目（整条/整行粒度，与 flattenDiff 同一条纪律）', () => {
    // 逐行断言**整行文法**，而不是只挑「含 ← 的行」看：切在半截时连箭头都可能被切掉，
    // 只挑箭头会漏掉最坏的那种形态（`sym0(a.c:1) , …（已截断）`）。
    const legal =
      /^(sym\d+\(a\.c:\d+\) ← (（未取到调用方）|c\d\d\(b\.c:\d+\)(, c\d\d\(b\.c:\d+\))*(, …（已截断）)?|…（已截断）)|…（已截断）)$/;
    const text = formatImpact(n2Impact, 300);

    for (const line of text.split('\n')) expect(line).toMatch(legal);
    expect(text).toContain('…（已截断）'); // 这一档预算下确实是截断形态，否则上面是全真
  });

  it('预算越大，印出的调用方条目单调不减（预算是「给多少信息」的旋钮，不是开关）', () => {
    const entries = (b: number): number => (formatImpact(n2Impact, b).match(/c\d\d\(b\.c:\d+\)/g) ?? []).length;
    const counts = [64, 256, 1024, 4096, 16_384].map(entries);

    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeGreaterThanOrEqual(counts[i - 1]);
    expect(counts[counts.length - 1]).toBeGreaterThan(counts[0]); // 不是开关：预算翻上去确实多印了
    expect(entries(1_000_000)).toBe(64 * 85); // 预算足够大 → 一条不少
  });
});

// —— ai-review-batching：大提交分批装箱（design §3）——

/** 单条 '+x' 行的文件：flatten = len('Index: '+path) + 1 + len('@@ -1,1 +1,1 @@') + 1 + len('+x')。
 *  path 为 3 字符（a.c/b.c/…）时 flatten 长 29 ⇒ diffFileCost = 30（手工可核，下面断言都用它）。 */
const oneLine = (path: string): DiffFile =>
  diffFile(path, [{ newStart: 1, lines: [{ t: '+', s: 'x' }] }]);

describe('splitIntoBatches', () => {
  it('总量恰等于阈值 → 仍单批（used + cost === budget 照样装入；编排层不超阈值根本不进本函数，这里钉「进了也不误拆」', () => {
    const r = splitIntoBatches([oneLine('a.c'), oneLine('b.c')], 60, 4);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c', 'b.c']]);
    expect(r.uncovered).toEqual([]);
  });

  it('超阈值 → 封批开新批；输入乱序时先按 path 排序（字典序，确定性）', () => {
    const r = splitIntoBatches([oneLine('c.c'), oneLine('a.c'), oneLine('b.c')], 60, 4);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c', 'b.c'], ['c.c']]);
    expect(r.uncovered).toEqual([]);
  });

  it('同目录文件字典序天然相邻 → 同批（头文件+实现文件的跨文件推理上下文不被拆散）', () => {
    // 7 字符 path 的 cost = 34（'Index: '+7=14，hunk 头 15，'+x' 2，分隔 +3 ⇒ flatten 33 + 1），
    // 两文件 68 ≤ 70 同批。（brief 原文 budget 60 系按 3 字符 path 的 cost 30 误算：34×2=68>60
    // 必拆批，与本用例意图相悖；60/30 边界已被其余用例钉死，故修断言侧参数、不动实现。）
    const r = splitIntoBatches([oneLine('lib/b.c'), oneLine('lib/a.c')], 70, 4);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['lib/a.c', 'lib/b.c']]);
  });

  it('单文件超预算 → 独占一批，不进 uncovered（「被截断地看了」≠「未覆盖」，批内由引擎侧兜底截断）', () => {
    const big = diffFile('big.c', [{ newStart: 1, lines: [{ t: '+', s: 'x'.repeat(100) }] }]); // cost ≈ 132 > 60
    const r = splitIntoBatches([oneLine('a.c'), big], 60, 4);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c'], ['big.c']]);
    expect(r.uncovered).toEqual([]);
  });

  it('批数超上限 → 保留字典序前 maxBatches 批（确定可复现），尾部进 uncovered（不静默丢）', () => {
    const files = ['a.c', 'b.c', 'c.c', 'd.c', 'e.c'].map(oneLine); // 预算 60 → [a,b],[c,d],[e]
    const r = splitIntoBatches(files, 60, 2);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c', 'b.c'], ['c.c', 'd.c']]);
    expect(r.uncovered).toEqual(['e.c']);
  });

  it('budgetChars=0 → 每文件独占批，受 maxBatches 兜住（行为有定义，不特判；该组合无意义属文档口径）', () => {
    const r = splitIntoBatches(['a.c', 'b.c', 'c.c'].map(oneLine), 0, 2);
    expect(r.batches.map((b) => b.map((f) => f.path))).toEqual([['a.c'], ['b.c']]);
    expect(r.uncovered).toEqual(['c.c']);
  });

  it('确定性：同输入两次调用结果 deepEqual（排序 + 贪心均无随机性）', () => {
    const files = ['d/x.c', 'a.c', 'd/y.c', 'b.c'].map(oneLine);
    expect(splitIntoBatches(files, 60, 3)).toEqual(splitIntoBatches(files, 60, 3));
  });

  it('diffFileCost：与 flattenDiff 成本模型同源（单文件成本 = flatten 长度 + 1 分隔）', () => {
    expect(diffFileCost(oneLine('a.c'))).toBe(flattenDiff([oneLine('a.c')], Infinity).length + 1);
  });

  it('不变式（design §3.1）：Σ diffFileCost ≤ budget ⇒ flattenDiff 全量无 TRUNCATION_MARK；预算再小 2 即截断', () => {
    const files = [oneLine('a.c'), oneLine('b.c')];
    const budget = files.reduce((n, f) => n + diffFileCost(f), 0); // = 60
    expect(flattenDiff(files, budget)).not.toContain(TRUNCATION_MARK);
    // 反向钉边界不是巧合宽裕：flatten 全量长 59（首文件的 +1 分隔在整批拼接时并不发生），
    // 预算 58 时最后一段装不下 → 输出确实截短。但带标记形态长 63（56+1+6）同样装不下，
    // flattenDiff 按既定纪律「宁可少个标记，不可越预算」退回不带标记的截断结果——
    // 58 这一档本就没有标记可看（brief 原文断言「标记出现」与该纪律矛盾，修断言侧）。
    const full = flattenDiff(files, budget);
    const cut = flattenDiff(files, budget - 2);
    expect(cut.length).toBeLessThan(full.length);
    expect(cut).not.toContain(TRUNCATION_MARK);
  });
});
