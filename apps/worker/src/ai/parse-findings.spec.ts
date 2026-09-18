import { describe, expect, it } from 'vitest';
import { parseFindings } from './parse-findings';

/**
 * `parseFindings` 是「LLM 文本 → 结构化 Finding」的适配层，逐项真值断言：
 * 合法项进 findings、非法项丢弃并计数、非 JSON 抛错、裸 `[]` 是合法答案。
 */

const valid = { path: 'libStore/StorePicMgr.c', line: 513, severity: 'warn', message: '未校验返回值' };

describe('parseFindings', () => {
  it('纯 JSON 数组 → 全部解析（geometry 逐字保留）', () => {
    const raw = JSON.stringify([valid, { path: 'a.c', line: null, severity: 'info', message: '命名不一致' }]);

    const result = parseFindings(raw);

    expect(result.findings).toEqual([valid, { path: 'a.c', line: null, severity: 'info', message: '命名不一致' }]);
    expect(result.dropped).toBe(0);
  });

  it('```json 围栏 → 正确抠出数组', () => {
    const raw = ['```json', JSON.stringify([valid]), '```'].join('\n');

    const result = parseFindings(raw);

    expect(result.findings).toEqual([valid]);
    expect(result.dropped).toBe(0);
  });

  it('无语言标记的 ``` 围栏 → 同样能抠出', () => {
    const raw = ['```', JSON.stringify([valid]), '```'].join('\n');

    expect(parseFindings(raw).findings).toEqual([valid]);
  });

  it('前后有寒暄文字 → 仍能抠出数组', () => {
    const raw = `好的，我逐条检查了这次变更。\n${JSON.stringify([valid])}\n以上是我的评审意见，请复核。`;

    const result = parseFindings(raw);

    expect(result.findings).toEqual([valid]);
    expect(result.dropped).toBe(0);
  });

  it('字段非法（severity=fatal）→ 该项被丢弃，dropped=1，合法项仍保留', () => {
    const raw = JSON.stringify([valid, { path: 'a.c', line: 1, severity: 'fatal', message: '等级不认识' }]);

    const result = parseFindings(raw);

    expect(result.findings).toEqual([valid]);
    expect(result.dropped).toBe(1);
  });

  it('缺 message / message 为空串 → 丢弃', () => {
    const raw = JSON.stringify([
      { path: 'a.c', line: 1, severity: 'warn' },
      { path: 'a.c', line: 1, severity: 'warn', message: '   ' },
    ]);

    const result = parseFindings(raw);

    expect(result.findings).toEqual([]);
    expect(result.dropped).toBe(2);
  });

  it('缺 path / path 为空串 → 丢弃（无锚点的整体判定由调用方补 path，不在本层猜）', () => {
    const raw = JSON.stringify([
      { line: 1, severity: 'warn', message: '没有 path' },
      { path: '', line: 1, severity: 'warn', message: '空 path' },
    ]);

    const result = parseFindings(raw);

    expect(result.findings).toEqual([]);
    expect(result.dropped).toBe(2);
  });

  it('line 非法（字符串 / 0 / 负数 / 小数）→ 置 null 而不是丢整项', () => {
    const raw = JSON.stringify([
      { path: 'a.c', line: '513', severity: 'warn', message: '字符串行号' },
      { path: 'a.c', line: 0, severity: 'warn', message: '零' },
      { path: 'a.c', line: -1, severity: 'warn', message: '负数' },
      { path: 'a.c', line: 1.5, severity: 'warn', message: '小数' },
    ]);

    const result = parseFindings(raw);

    expect(result.findings.map((f) => f.line)).toEqual([null, null, null, null]);
    expect(result.findings.map((f) => f.message)).toEqual(['字符串行号', '零', '负数', '小数']);
    expect(result.dropped).toBe(0);
  });

  it('line 缺省 → null', () => {
    expect(parseFindings(JSON.stringify([{ path: 'a.c', severity: 'warn', message: 'x' }])).findings).toEqual([
      { path: 'a.c', line: null, severity: 'warn', message: 'x' },
    ]);
  });

  it('evidence 非空字符串才保留，空白/非字符串一律省略该字段', () => {
    const raw = JSON.stringify([
      { path: 'a.c', line: 1, severity: 'warn', message: 'a', evidence: '  ' },
      { path: 'a.c', line: 1, severity: 'warn', message: 'b', evidence: 42 },
      { path: 'a.c', line: 1, severity: 'warn', message: 'c', evidence: '证据行' },
    ]);

    const result = parseFindings(raw);

    expect('evidence' in result.findings[0]).toBe(false);
    expect('evidence' in result.findings[1]).toBe(false);
    expect(result.findings[2].evidence).toBe('证据行');
  });

  it('数组里混入非对象项 → 丢弃并计数', () => {
    const raw = JSON.stringify([valid, '一条字符串', null, 7]);

    const result = parseFindings(raw);

    expect(result.findings).toEqual([valid]);
    expect(result.dropped).toBe(3);
  });

  it('非 JSON（纯寒暄、被 reasoning 占满、空串）→ 抛错', () => {
    expect(() => parseFindings('这次提交看起来没什么问题，但我不太确定。')).toThrow();
    expect(() => parseFindings('')).toThrow();
    expect(() => parseFindings('   ')).toThrow();
  });

  it('对象而不是数组（{"findings":[]}）→ 抛错（模板给的是裸数组）', () => {
    expect(() => parseFindings(JSON.stringify({ findings: [valid] }))).toThrow();
  });

  it(`裸 '[]' → findings=[] 且不抛错（"找不到问题"是合法答案）`, () => {
    expect(parseFindings('[]')).toEqual({ findings: [], dropped: 0 });
    expect(parseFindings('```json\n[]\n```')).toEqual({ findings: [], dropped: 0 });
  });
});
