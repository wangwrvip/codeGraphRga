import { describe, expect, it } from 'vitest';
import { heuristicTerms, parseTermsJson, termDictSection } from './extract-terms';

/**
 * §5.1 提词：LLM 提词非法/缺失时的兜底是启发式切词。两条纪律：
 * 1. 纯中文问题切不出词 → `[]` 是**明文语义**（兜底命中注定差，不是失败——T9 照常走检索）；
 * 2. 提词输出解析**只认合法 JSON 字符串数组**，任何非法一律 `null` 交给调用方降级，绝不猜。
 */
describe('heuristicTerms', () => {
  it("英文问题 'picStore_DISK 调用者' → ['picStore', 'disk']：snake_case 边界拆段、纯大写段小写化，camelCase 段整体保留", () => {
    expect(heuristicTerms('picStore_DISK 调用者')).toEqual(['picStore', 'disk']);
  });

  it('重复词（含大小写变体）去重，只保留首个形态，不占配额', () => {
    expect(heuristicTerms('PicStore picStore PICSTORE 调用者')).toEqual(['PicStore']);
  });

  it('超过 QA_EXTRACT_MAX_TERMS(8) 个词 → 按出现顺序截断为前 8 个', () => {
    expect(heuristicTerms('aa bb cc dd ee ff gg hh ii jj')).toEqual(['aa', 'bb', 'cc', 'dd', 'ee', 'ff', 'gg', 'hh']);
  });

  it('纯中文问题 → []（兜底命中注定差是明文语义，不是失败）', () => {
    expect(heuristicTerms('怎么配置录像计划？')).toEqual([]);
  });

  it('单字符英文不产出词（token 至少 2 个字符，单字符检索只有噪声）', () => {
    expect(heuristicTerms('a b c picStore')).toEqual(['picStore']);
  });
});

describe('parseTermsJson', () => {
  it('JSON 字符串数组 → 原样返回', () => {
    expect(parseTermsJson('["a","b"]')).toEqual(['a', 'b']);
  });

  it('9 个词 → 截断为前 8 个', () => {
    const nine = JSON.stringify(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9']);
    expect(parseTermsJson(nine)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8']);
  });

  it('非数组 / 非 JSON / 含非字符串项 → null（任何非法一律交启发式兜底）', () => {
    expect(parseTermsJson('{"a":1}')).toBeNull();
    expect(parseTermsJson('不是json')).toBeNull();
    expect(parseTermsJson('["a",1]')).toBeNull();
  });

  it('空数组 / 空字符串项 → null（空词对检索无意义）', () => {
    expect(parseTermsJson('[]')).toBeNull();
    expect(parseTermsJson('["a",""]')).toBeNull();
  });
});

describe('termDictSection', () => {
  it('空词典 → 空串（调用方不追加任何内容，提词行为与无词典完全一致）', () => {
    expect(termDictSection([])).toBe('');
  });

  it('有词典 → 追加段含对照说明与全部条目（中文词→英文词列表），条目按配置顺序排列', () => {
    const section = termDictSection([
      { zh: '录像', en: ['record', 'store'] },
      { zh: '抓图', en: ['pic', 'capture'] },
    ]);
    expect(section).toContain('业务术语对照表');
    expect(section).toContain('录像→record,store');
    expect(section).toContain('抓图→pic,capture');
    // 保序：词典是运维手写的业务对照，配置顺序即优先级提示
    expect(section.indexOf('录像→record,store')).toBeLessThan(section.indexOf('抓图→pic,capture'));
  });
});
