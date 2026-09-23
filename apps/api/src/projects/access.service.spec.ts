import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { parseUserIds } from './access.service';

describe('parseUserIds（PUT 校验面）', () => {
  it('非数组 → 400「userIds 必须是数组」', () => {
    for (const bad of [undefined, null, '1,2', 42, {}]) {
      expect(() => parseUserIds(bad)).toThrow(BadRequestException);
      try { parseUserIds(bad); } catch (e) { expect((e as BadRequestException).message).toBe('userIds 必须是数组'); }
    }
  });

  it('含非正整数（含字符串数字/小数/0/负数）→ 400「userIds 必须是正整数数组」', () => {
    for (const bad of [[1, '2'], [1.5], [0], [-3], [1, null]]) {
      try { parseUserIds(bad); throw new Error('应抛 400'); }
      catch (e) {
        if (!(e instanceof BadRequestException)) throw e;
        expect(e.message).toBe('userIds 必须是正整数数组');
      }
    }
  });

  it('重复 id → 400「userIds 含重复 id」', () => {
    try { parseUserIds([5, 5]); throw new Error('应抛 400'); }
    catch (e) {
      if (!(e instanceof BadRequestException)) throw e;
      expect(e.message).toBe('userIds 含重复 id');
    }
  });

  it('合法：空数组（= 清空名单）与正常数组原样返回副本', () => {
    expect(parseUserIds([])).toEqual([]);
    expect(parseUserIds([3, 1])).toEqual([3, 1]);
  });
});
