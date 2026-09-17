import { describe, expect, it } from 'vitest';
import { LruTtlCache } from './lru-ttl-cache';

describe('LruTtlCache：diff/HEAD 缓存（命中/过期/容量）', () => {
  it('命中与未命中', () => {
    const c = new LruTtlCache<number>(2, 60_000);
    c.set('a', 1);
    expect(c.get('a')).toBe(1);
    expect(c.get('b')).toBeUndefined();
  });

  it('TTL 过期（注入时钟）', () => {
    let now = 1_000;
    const c = new LruTtlCache<number>(2, 60_000, () => now);
    c.set('a', 1);
    now += 59_999;
    expect(c.get('a')).toBe(1);
    now += 2;   // 超过 60s
    expect(c.get('a')).toBeUndefined();
    c.set('b', 2);           // 过期键不占容量
    expect(c.size).toBe(1);
  });

  it('容量淘汰：淘汰最久未用（get 刷新位序）', () => {
    let now = 1_000;
    const c = new LruTtlCache<string>(2, 60_000, () => now);
    c.set('a', 'A'); c.set('b', 'B');
    c.get('a');              // a 变为最近使用
    now += 1;
    c.set('c', 'C');         // 淘汰 b
    expect(c.get('a')).toBe('A');
    expect(c.get('b')).toBeUndefined();
    expect(c.get('c')).toBe('C');
  });
});
