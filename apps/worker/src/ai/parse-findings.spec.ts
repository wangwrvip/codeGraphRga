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
    // 修复轮 I-2：返回值新增 emptyArrayAnswer 字段，故此处由「整体 toEqual」改为「逐字段断言」。
    // 断言的强度未降低（findings/dropped 逐字段，另加空数组答案的判定），只是不再把整对象形状写死。
    const bare = parseFindings('[]');
    expect(bare.findings).toEqual([]);
    expect(bare.dropped).toBe(0);
    expect(bare.emptyArrayAnswer).toBe(true);

    const fenced = parseFindings('```json\n[]\n```');
    expect(fenced.findings).toEqual([]);
    expect(fenced.dropped).toBe(0);
    expect(fenced.emptyArrayAnswer).toBe(true);
  });
});

/**
 * 修复轮追加（I-2）：`emptyArrayAnswer` 由**解析结果**给出，而不是由调用方用裸正则扫 raw
 * 文本判定。裸正则（`/\[\s*\]/`）会把「坏输出里恰好有一对空括号」误判成「模型明确回了空
 * 数组」⇒ 用户看到「AI 看过了，没问题」，而实际是模型输出坏了（本 change 反复防的静默降级）。
 *
 * 本组用例**追加**，不改动上面的既有断言。
 */
describe('parseFindings：空数组答案的判定归解析层所有（I-2）', () => {
  it(`裸 '[]' → emptyArrayAnswer=true（明确的「找不到问题」）`, () => {
    expect(parseFindings('[]')).toEqual({ findings: [], dropped: 0, emptyArrayAnswer: true });
  });

  it(`围栏包裹的 '[]' → emptyArrayAnswer=true`, () => {
    expect(parseFindings('```json\n[]\n```').emptyArrayAnswer).toBe(true);
  });

  it(`带寒暄的 '[]' → emptyArrayAnswer=true`, () => {
    expect(parseFindings('经检查，本次变更未见明显问题。\n[]').emptyArrayAnswer).toBe(true);
  });

  it('围栏内为空的坏输出（```json\\n```）→ 抛错，绝不算作「空数组答案」', () => {
    // 裸正则 /\[\s*\]/ 会因为整体文本里出现了一对空括号而误判；解析层按括号配对抠不出数组
    expect(() => parseFindings('```json\n```')).toThrow();
  });

  it('哈希里含空数组的坏输出（未有结论就先抛错）→ 抛错，不算作「空数组答案」', () => {
    expect(() => parseFindings('{"findings":[{"message":[]}]}')).toThrow();
  });

  it('括号未闭合（输出被截断）→ 抛错，且错误信息点明「截断」而不是「没有数组」', () => {
    // 这条与上一条是两种不同的坏法，分开报才能定位（前者是模型没给数组，后者是输出被砍断）
    expect(() => parseFindings('[{"path":"a.c", "message":"x"}')).toThrow(/截断/);
  });

  it('有 Finding 时 emptyArrayAnswer=false（它不是空数组答案）', () => {
    const r = parseFindings(JSON.stringify([valid]));

    expect(r.findings).toEqual([valid]);
    expect(r.emptyArrayAnswer).toBe(false);
  });

  it('全是非法项（空数组但非「空数组答案」）→ emptyArrayAnswer=false，调用方据此重试', () => {
    const r = parseFindings(JSON.stringify([{ path: 'a.c', line: 1, severity: 'fatal', message: 'x' }]));

    expect(r.findings).toEqual([]);
    expect(r.dropped).toBe(1);
    expect(r.emptyArrayAnswer).toBe(false);
  });
});
