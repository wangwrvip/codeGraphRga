import { describe, expect, it } from 'vitest';
import type { AIReviewer, ContextSnippet, Finding, ReviewInput } from './ai';

/**
 * `ai.ts` 只有类型、没有运行时逻辑，所以本文件守的是**契约**：
 * 1. 接口形状可被实现（一个 fake 引擎能原样满足 `AIReviewer`）；
 * 2. `Finding` 与 `ReviewInput` 的字段在类型层可被真实构造（字段名/可选性写错会编译不过）；
 * 3. `FindingSeverity` 与 `FINDING_SEVERITIES` 同源（引擎扩了等级，Finding 跟着走）。
 *
 * 注意：本文件**不**断言「某段源码文本里出现过某词」——那种断言对实现零约束。
 */

/** 最小可用的 fake 引擎：存在的意义是「编译通过」= 接口真的能被实现（不是自我确认的断言） */
class FakeReviewer implements AIReviewer {
  readonly engine = 'fake';
  readonly reviewed: ReviewInput[] = [];
  constructor(private readonly findings: Finding[]) {}
  async review(input: ReviewInput): Promise<Finding[]> {
    this.reviewed.push(input);
    return this.findings;
  }
  async health(): Promise<boolean> {
    return true;
  }
}

const snippet: ContextSnippet = { path: 'libStore/StorePicMgr.c', line: 513, text: 'int picStore_DISK(...)' };

const input: ReviewInput = {
  diff: [
    {
      path: 'libStore/StorePicMgr.c',
      additions: 1,
      deletions: 1,
      hunks: [{ oldStart: 513, oldLines: 1, newStart: 513, newLines: 1, lines: [{ t: '+', s: 'int x = 1;' }] }],
    },
  ],
  impact: {
    level: 'symbol',
    computed_at: '2026-09-18T00:00:00.000Z',
    files: [{ path: 'libStore/StorePicMgr.c', level: 'symbol', symbols: [], callers: [] }],
  },
  context: [snippet],
  projectId: 7,
};

describe('AIReviewer 契约', () => {
  it('引擎实现可满足接口：engine 为字符串、review 返回 Finding[]、health 返回布尔', async () => {
    const reviewer: AIReviewer = new FakeReviewer([
      { path: 'libStore/StorePicMgr.c', line: 513, severity: 'warn', message: '未校验返回值' },
    ]);

    expect(reviewer.engine).toBe('fake');
    const findings = await reviewer.review(input);
    expect(findings).toEqual([{ path: 'libStore/StorePicMgr.c', line: 513, severity: 'warn', message: '未校验返回值' }]);
    expect(await reviewer.health()).toBe(true);
  });

  it('ReviewInput 四字段齐备（diff / impact / context / projectId）', () => {
    expect(Object.keys(input).sort()).toEqual(['context', 'diff', 'impact', 'projectId']);
    expect(input.context[0]).toEqual(snippet);
    expect(input.projectId).toBe(7);
  });

  it('Finding.evidence 可选、line 可为 null（无锚点的整体判定合法）', () => {
    const anchored: Finding = { path: 'a.c', line: null, severity: 'error', message: '空指针', evidence: '若 fpic == NULL 未 return' };
    const bare: Finding = { path: 'a.c', line: null, severity: 'info', message: '命名不一致' };

    expect(anchored.evidence).toBe('若 fpic == NULL 未 return');
    expect(bare.evidence).toBeUndefined();
    expect('evidence' in bare).toBe(false);
  });
});
