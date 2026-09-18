import { describe, expect, it } from 'vitest';
import type { CommitImpact, ImpactFile } from '../api';
import { callersNote, fileTag, panelState, symbolCount } from './impact-rows';

const sym = (name: string, path: string, line: number) => ({ name, path, line, kind: 'function', url: `/browse/p/j/${path}#L${line}` });

describe('影响面面板派生逻辑', () => {
  it('panelState：null → 空态（调用方直接传 null 时的兜底）', () => {
    expect(panelState(null)).toBe('empty');
  });

  it('panelState：level="unavailable" → 降级提示（不报错）', () => {
    const impact: CommitImpact = { level: 'unavailable', computed_at: '', reason: '尚未计算', files: [] };
    expect(panelState(impact)).toBe('unavailable');
  });

  it('panelState：level="unavailable" 但整份算不出来也有文件时仍走降级分支（以 level 为准，不看 files）', () => {
    // 形状防御：level 是唯一判据，files 长度不参与裁决
    const impact: CommitImpact = { level: 'unavailable', computed_at: 'x', reason: '索引缺失', files: [] };
    expect(panelState(impact)).toBe('unavailable');
  });

  it('panelState：空 diff（level="symbol" 且 files 为空）→ ready 而非 empty（是「算过了、无变更符号」）', () => {
    const impact: CommitImpact = { level: 'symbol', computed_at: '2026-09-18T10:00:00.000Z', files: [] };
    expect(panelState(impact)).toBe('ready');
  });

  it('panelState：有文件 → ready', () => {
    const impact: CommitImpact = {
      level: 'symbol', computed_at: 'x',
      files: [{ path: 'a.c', level: 'symbol', symbols: [sym('f', 'a.c', 1)], callers: [] }],
    };
    expect(panelState(impact)).toBe('ready');
  });

  it('panelState：files 非数组（jsonb 被写坏 / 形状变更）→ unavailable，不抛错', () => {
    // 组件渲染的是 HTTP 响应，运行期无字段校验；若直接 for-of 遍历会 TypeError，
    // 在渲染期打掉整个评审页（T15 会把它挂在评审详情页），而不只是影响面段落。
    const broken = { level: 'symbol', computed_at: 'x', files: null } as unknown as CommitImpact;
    expect(() => panelState(broken)).not.toThrow();
    expect(panelState(broken)).toBe('unavailable');
  });

  it('panelState：files 缺失（undefined）→ unavailable，不抛错', () => {
    const broken = { level: 'symbol', computed_at: 'x' } as unknown as CommitImpact;
    expect(panelState(broken)).toBe('unavailable');
  });

  it('symbolCount：files 非数组 → 全零计数，不抛错', () => {
    const broken = { level: 'symbol', computed_at: 'x', files: 'oops' } as unknown as CommitImpact;
    expect(() => symbolCount(broken)).not.toThrow();
    expect(symbolCount(broken)).toEqual({ files: 0, symbols: 0, callers: 0 });
  });

  it('fileTag：level="file" 标「文件级」并带上 reason；level="symbol" 不标', () => {
    const fileLevel: ImpactFile = { path: 'a.c', level: 'file', reason: '文件级降级，未取调用方', symbols: [], callers: [] };
    const symbolLevel: ImpactFile = { path: 'b.c', level: 'symbol', symbols: [sym('f', 'b.c', 1)], callers: [sym('g', 'c.c', 2)] };
    expect(fileTag(fileLevel)).toEqual({ text: '文件级', reason: '文件级降级，未取调用方' });
    expect(fileTag(symbolLevel)).toBeNull();
  });

  it('callersNote：文件级降级的空 callers **不是**「没有调用方」——必须给出降级说明而不是「无」', () => {
    const fileLevel: ImpactFile = { path: 'a.c', level: 'file', reason: '文件级降级，未取调用方', symbols: [], callers: [] };
    expect(callersNote(fileLevel)).toEqual({ empty: true, text: '文件级降级，未取调用方' });
  });

  it('callersNote：symbol 级命中但确实无调用方 → 「无调用方」（与降级可区分）', () => {
    const symbolLevel: ImpactFile = { path: 'b.c', level: 'symbol', symbols: [sym('f', 'b.c', 1)], callers: [] };
    expect(callersNote(symbolLevel)).toEqual({ empty: true, text: '无调用方' });
  });

  it('callersNote：有调用方 → 不显示空态文案', () => {
    const symbolLevel: ImpactFile = { path: 'b.c', level: 'symbol', symbols: [sym('f', 'b.c', 1)], callers: [sym('g', 'c.c', 2)] };
    expect(callersNote(symbolLevel)).toEqual({ empty: false, text: '' });
  });

  it('callersNote：callers 非数组（jsonb 被写坏 / 形状变更）→ 按空数组降级，不抛错；level="file" 走降级文案', () => {
    // 组件渲染的是 HTTP 响应，运行期无字段校验；T15 把 ImpactPanel 挂上评审详情页后，
    // callersNote 对每个文件**无条件**执行，裸读 file.callers.length 会在渲染期 TypeError、
    // 打掉整个评审页。加固口径与 symbolCount 一致（Array.isArray ? : []），
    // 非数组按「无调用方」的既有降级语义处理，也就是当空数组看待。
    const brokenFileLevel = { path: 'a.c', level: 'file', reason: '文件级降级，未取调用方', symbols: [], callers: null } as unknown as ImpactFile;
    expect(() => callersNote(brokenFileLevel)).not.toThrow();
    expect(callersNote(brokenFileLevel)).toEqual({ empty: true, text: '文件级降级，未取调用方' });
  });

  it('callersNote：callers 非数组 → 普通（level="symbol"）走「无调用方」，不抛错', () => {
    const brokenSymbolLevel = { path: 'b.c', level: 'symbol', symbols: [sym('f', 'b.c', 1)], callers: 'oops' } as unknown as ImpactFile;
    expect(() => callersNote(brokenSymbolLevel)).not.toThrow();
    expect(callersNote(brokenSymbolLevel)).toEqual({ empty: true, text: '无调用方' });
  });

  it('callersNote：callers 缺失（undefined）→ 按空数组降级，不抛错（两路文案分别为降级说明与「无调用方」）', () => {
    const missingFileLevel = { path: 'a.c', level: 'file', reason: '文件级降级，未取调用方', symbols: [] } as unknown as ImpactFile;
    const missingSymbolLevel = { path: 'b.c', level: 'symbol', symbols: [sym('f', 'b.c', 1)] } as unknown as ImpactFile;
    expect(() => callersNote(missingFileLevel)).not.toThrow();
    expect(callersNote(missingFileLevel)).toEqual({ empty: true, text: '文件级降级，未取调用方' });
    expect(callersNote(missingSymbolLevel)).toEqual({ empty: true, text: '无调用方' });
  });

  it('symbolCount：汇总各类计数（文件数 / 符号数 / 调用方数），文件级降级计 0 调用方', () => {
    const impact: CommitImpact = {
      level: 'symbol', computed_at: 'x',
      files: [
        { path: 'a.c', level: 'symbol', symbols: [sym('f', 'a.c', 1), sym('g', 'a.c', 2)], callers: [sym('h', 'z.c', 3)] },
        { path: 'b.c', level: 'file', reason: '文件级降级，未取调用方', symbols: [sym('i', 'b.c', 4)], callers: [] },
      ],
    };
    expect(symbolCount(impact)).toEqual({ files: 2, symbols: 3, callers: 1 });
  });
});
