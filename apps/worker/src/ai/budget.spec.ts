import { describe, expect, it } from 'vitest';
import type { DiffFile } from '@kb/shared';
import type { ContextSnippet } from '@kb/shared';
import { flattenDiff, pickContext } from './budget';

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
