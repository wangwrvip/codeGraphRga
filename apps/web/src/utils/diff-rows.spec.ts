import { describe, expect, it } from 'vitest';
import type { DiffFileDto } from '../api';
import {
  TRUNCATE, buildRows, contentRowCount, hasVisibleNewLine, isTruncated, rowsOf, visibleRows,
} from './diff-rows';

const hunk = (oldStart: number, newStart: number, lines: Array<[' ' | '-' | '+', string]>) => ({
  oldStart, oldLines: lines.length, newStart, newLines: lines.length,
  lines: lines.map(([t, s]) => ({ t, s })),
});

/** 两处改动、相隔很远的多 hunk 文件——正是「每个 hunk 重复渲染整个文件」暴露形状 */
const twoHunk: DiffFileDto = {
  path: 'a.c', additions: 2, deletions: 1,
  hunks: [
    hunk(10, 10, [[' ', 'ctxA'], ['-', 'oldA'], ['+', 'newA']]),
    hunk(500, 500, [[' ', 'ctxB'], ['+', 'newB']]),
  ],
};

describe('diff 行构建', () => {
  it('单 hunk：上下文与增删按行号配对', () => {
    const rows = rowsOf(twoHunk.hunks[0]);
    expect(rows).toEqual([
      { ctx: 'ctxA', lnDel: 10, lnAdd: 10 },
      { del: 'oldA', add: 'newA', lnDel: 11, lnAdd: 11 },
    ]);
  });

  it('多 hunk：整个文件只按顺序渲染一遍，每行恰好出现一次', () => {
    // 逐行精确比对——若在 hunk 循环内重复构建（历史 bug），这里会看到整段内容重复出现
    expect(buildRows(twoHunk)).toEqual([
      { hunk: '@@ -10,3 +10,3 @@' },
      { ctx: 'ctxA', lnDel: 10, lnAdd: 10 },
      { del: 'oldA', add: 'newA', lnDel: 11, lnAdd: 11 },   // -/+ 连续块配对成一行并排显示
      { hunk: '@@ -500,2 +500,2 @@' },
      { ctx: 'ctxB', lnDel: 500, lnAdd: 500 },
      { add: 'newB', lnAdd: 501 },
    ]);
  });

  it('每个 hunk 恰好一个头行，头的条数 = hunk 数（不是 hunk 数 × 文件行数）', () => {
    const headers = buildRows(twoHunk).filter((r) => r.hunk !== undefined);
    expect(headers).toHaveLength(2);
    expect(headers[0].hunk).toBe('@@ -10,3 +10,3 @@');
    expect(headers[1].hunk).toBe('@@ -500,2 +500,2 @@');
    // 头行只出现在其所属 hunk 内容之前，而不是被当成代码行混进内容里
    const idx = buildRows(twoHunk).findIndex((r) => r.hunk === '@@ -500,2 +500,2 @@');
    expect(buildRows(twoHunk)[idx + 1]).toMatchObject({ ctx: 'ctxB' });
  });

  it('contentRowCount 不计 hunk 头', () => {
    expect(contentRowCount(twoHunk)).toBe(4);      // ctxA / (oldA,newA) / ctxB / newB
    expect(buildRows(twoHunk)).toHaveLength(6);    // 4 内容 + 2 头
  });

  it('截断按内容行算且保留头行；展开后返回全部', () => {
    const many: DiffFileDto = {
      path: 'big.c', additions: 0, deletions: 0,
      hunks: [hunk(1, 1, Array.from({ length: TRUNCATE + 10 }, () => [' ', 'x'] as [' ', string]))],
    };
    const truncated = visibleRows(many, false);
    expect(truncated.filter((r) => r.hunk === undefined)).toHaveLength(TRUNCATE);
    expect(truncated.filter((r) => r.hunk !== undefined)).toHaveLength(1);   // 头始终保留
    expect(isTruncated(many, false)).toBe(true);
    expect(isTruncated(many, true)).toBe(false);
    expect(visibleRows(many, true)).toHaveLength(TRUNCATE + 11);
  });

  it('未超限的文件不截断', () => {
    expect(isTruncated(twoHunk, false)).toBe(false);
    expect(visibleRows(twoHunk, false)).toHaveLength(6);
  });

  it('hasVisibleNewLine：只认默认可显示的新增侧行号', () => {
    expect(hasVisibleNewLine(twoHunk, 10)).toBe(true);   // 上下文行
    expect(hasVisibleNewLine(twoHunk, 11)).toBe(true);   // -/+ 配对行
    expect(hasVisibleNewLine(twoHunk, 500)).toBe(true);
    expect(hasVisibleNewLine(twoHunk, 501)).toBe(true);
    expect(hasVisibleNewLine(twoHunk, 12)).toBe(false);  // 不存在

    // 纯删除行没有新增侧行号
    const delOnly: DiffFileDto = {
      path: 'd.c', additions: 0, deletions: 1,
      hunks: [hunk(5, 5, [['-', 'gone']])],
    };
    expect(hasVisibleNewLine(delOnly, 5)).toBe(false);

    // 超过 TRUNCATE 的内容行不渲染，定位不到
    const many: DiffFileDto = {
      path: 'big.c', additions: 0, deletions: 0,
      hunks: [hunk(1, 1, Array.from({ length: TRUNCATE + 10 }, () => [' ', 'x'] as [' ', string]))],
    };
    expect(hasVisibleNewLine(many, TRUNCATE)).toBe(true);
    expect(hasVisibleNewLine(many, TRUNCATE + 1)).toBe(false);
  });
});
