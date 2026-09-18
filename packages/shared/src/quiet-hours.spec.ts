import { describe, expect, it } from 'vitest';
import { isQuietAt, type QuietHours } from './quiet-hours';

const SH = 'Asia/Shanghai';
const win = (from: string, to: string, tz = 'UTC'): QuietHours => ({ from, to, tz });
const at = (iso: string): Date => new Date(iso);

describe('isQuietAt：静默时段判定（纯函数，跨零点正确）', () => {
  it('跨零点区间 22:00–08:00：边界闭开（from 含、to 不含）', () => {
    const w = win('22:00', '08:00');
    expect(isQuietAt(at('2026-09-18T22:00:00Z'), w)).toBe(true); // 起点含
    expect(isQuietAt(at('2026-09-18T23:00:00Z'), w)).toBe(true);
    expect(isQuietAt(at('2026-09-18T07:59:00Z'), w)).toBe(true);
    expect(isQuietAt(at('2026-09-18T08:00:00Z'), w)).toBe(false); // 终点不含
    expect(isQuietAt(at('2026-09-18T21:59:00Z'), w)).toBe(false);
  });

  it('同日区间 09:00–18:00', () => {
    const w = win('09:00', '18:00');
    expect(isQuietAt(at('2026-09-18T12:00:00Z'), w)).toBe(true);
    expect(isQuietAt(at('2026-09-18T08:00:00Z'), w)).toBe(false);
    expect(isQuietAt(at('2026-09-18T19:00:00Z'), w)).toBe(false);
  });

  it('null → 恒 false（项目未配静默时段）', () => {
    expect(isQuietAt(at('2026-09-18T23:00:00Z'), null)).toBe(false);
    expect(isQuietAt(at('2026-09-18T12:00:00Z'), null)).toBe(false);
  });

  it('按 tz 的本地时间判定，而非进程本地时间', () => {
    const now = at('2026-09-18T15:30:00Z'); // 北京时间 23:30
    expect(isQuietAt(now, win('22:00', '08:00', SH))).toBe(true);
    expect(isQuietAt(now, win('22:00', '08:00', 'UTC'))).toBe(false); // 同一时刻 UTC 15:30
    expect(isQuietAt(at('2026-09-18T00:30:00Z'), win('22:00', '08:00', SH))).toBe(false); // 北京 08:30
  });

  it('午夜 00:00 归属当日（防 h24 把 0 点写成 24:00）', () => {
    expect(isQuietAt(at('2026-09-18T00:00:00Z'), win('22:00', '08:00'))).toBe(true);
    expect(isQuietAt(at('2026-09-18T00:00:00Z'), win('01:00', '02:00'))).toBe(false);
  });

  it('非法 tz → 不抛错，退化为按 UTC 判定', () => {
    const w = win('14:00', '18:00', 'Not/AZone');
    expect(() => isQuietAt(at('2026-09-18T15:30:00Z'), w)).not.toThrow();
    expect(isQuietAt(at('2026-09-18T15:30:00Z'), w)).toBe(true); // UTC 15:30 落在区间内
    expect(isQuietAt(at('2026-09-18T19:30:00Z'), w)).toBe(false);
  });

  it('非法或相等的 HH:mm → 恒 false（配置写错不得把通知静默吞掉）', () => {
    expect(isQuietAt(at('2026-09-18T23:00:00Z'), win('25:00', '08:00'))).toBe(false);
    expect(isQuietAt(at('2026-09-18T23:00:00Z'), win('', ''))).toBe(false);
    expect(isQuietAt(at('2026-09-18T23:00:00Z'), win('22:00', '22:00'))).toBe(false); // 相等 = 空区间
  });
});
