import { describe, expect, it } from 'vitest';
import type { DiffFile, Finding } from '@kb/shared';
import { anchorFindings } from './anchor-findings';

/**
 * 锚点校验纯函数（OPT-07）：保护「AI 意见的行号只允许落在本次 diff 的变更行区间内，
 * 否则退化为整体意见」这条防线；leaked 行号会让评审页把意见锚到错误位置。
 */
const diff: DiffFile[] = [
  {
    path: 'a.c',
    additions: 1,
    deletions: 1,
    hunks: [
      {
        oldStart: 10, oldLines: 2, newStart: 10, newLines: 2,
        lines: [
          { t: '-', s: 'old' },
          { t: '+', s: 'new' },
          { t: ' ', s: 'ctx' },
        ],
      },
      { oldStart: 50, oldLines: 0, newStart: 50, newLines: 1, lines: [{ t: '+', s: 'added' }] },
    ],
  },
  {
    path: 'deleted-only.c',
    additions: 0,
    deletions: 1,
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 0, lines: [{ t: '-', s: 'x;' }] }],
  },
];

const finding = (over: Partial<Finding>): Finding => ({
  path: 'a.c', line: 10, severity: 'warn', message: '问题', ...over,
});

describe('anchorFindings：两引擎共用的行号/路径锚点校验', () => {
  it('命中变更区间的意见原样保留；整体意见（line=null）不计数 dropped', () => {
    const input = [
      finding({ line: 10 }),
      finding({ line: 11 }),
      finding({ line: 50 }),
      finding({ line: null, message: '整体意见' }),
    ];
    const r = anchorFindings(diff, input);
    expect(r.findings).toEqual(input);
    expect(r.dropped).toBe(0);
  });

  it('行号不在变更区间（含区间外/纯删除 hunk）→ line 置 null 且计 dropped', () => {
    const r = anchorFindings(diff, [
      finding({ line: 1 }),
      finding({ line: 999 }),
      finding({ path: 'deleted-only.c', line: 1 }),
    ]);
    expect(r.findings.map((f) => f.line)).toEqual([null, null, null]);
    expect(r.dropped).toBe(3);
    // message 不受影响：只去锚点不丢意见
    expect(r.findings[0].message).toBe('问题');
  });

  it('path 不在本次 diff 内 → line 置 null（不锚到别处）', () => {
    const r = anchorFindings(diff, [finding({ path: 'other.c', line: 10 })]);
    expect(r.findings).toEqual([finding({ path: 'other.c', line: null })]);
    expect(r.dropped).toBe(1);
  });

  it('空 findings 或空 diff 安全返回', () => {
    expect(anchorFindings(diff, [])).toEqual({ findings: [], dropped: 0 });
    const r = anchorFindings([], [finding({ line: 10 })]);
    expect(r.findings).toEqual([finding({ line: null })]);
    expect(r.dropped).toBe(1);
  });
});
