import { describe, expect, it } from 'vitest';
import { clampInt } from './clamp';

describe('clampInt：查询参数钳位（M-2 同款收口）', () => {
  it('默认值：undefined/空串/非数字', () => {
    expect(clampInt(undefined, 20, 1, 50)).toBe(20);
    expect(clampInt('', 20, 1, 50)).toBe(20);
    expect(clampInt('abc', 20, 1, 50)).toBe(20);
  });
  it('钳位 [1,50]', () => {
    expect(clampInt('0', 20, 1, 50)).toBe(1);
    expect(clampInt('-3', 20, 1, 50)).toBe(1);
    expect(clampInt('999', 20, 1, 50)).toBe(50);
    expect(clampInt('7.9', 20, 1, 50)).toBe(7);
  });
});
