import { describe, expect, it } from 'vitest';
import { maskHookToken, safeTokenEqual } from './hook-token';

describe('safeTokenEqual（定时安全比较）', () => {
  it('相同 token → true', () => {
    expect(safeTokenEqual('abc', 'abc')).toBe(true);
  });

  it('等长但不同 token → false', () => {
    expect(safeTokenEqual('abc', 'abd')).toBe(false);
  });

  it('长度不等 → false 且不抛错（timingSafeEqual 对不等长会抛）', () => {
    expect(safeTokenEqual('abc', 'abcd')).toBe(false);
  });

  it('未提供 token（undefined）→ false', () => {
    expect(safeTokenEqual(undefined, 'abc')).toBe(false);
  });

  it('空串与空串相等 → true（"未配置"的语义由控制器侧的 404 守卫负责，本函数不做判断）', () => {
    expect(safeTokenEqual('', '')).toBe(true);
  });

  it('长 token 也走同一路径（多字节安全）', () => {
    const t = 'supersecrettoken-0123456789';
    expect(safeTokenEqual(t, t)).toBe(true);
    expect(safeTokenEqual(`${t}x`, t)).toBe(false);
  });
});

describe('maskHookToken（项目 hook token 明文 → 掩码）', () => {
  it('保留前 2 后 2', () => {
    expect(maskHookToken('supersecrettoken')).toBe('su***en');
  });

  it('短 token（< 8 位）不保留首尾，避免掩码本身把 token 完整还原', () => {
    // 「前 2 后 2」对 4 位 token 会得到 ab+cd，等于明文回显；因此短 token 整体掩码。
    expect(maskHookToken('abcd')).toBe('****');
  });
});
