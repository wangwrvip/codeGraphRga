import { describe, expect, it } from 'vitest';
import { TokenBucket } from './rate-limit';

/**
 * rate-limit.ts 用例（T11）：令牌桶按 userId 隔离，now 注入假时钟驱动补充，
 * 不真等 1 分钟。语义：桶初始满（burst），取令牌不等待——有则扣、无则 false。
 */

describe('TokenBucket：进程内令牌桶（按 userId）', () => {
  it('burst=10：同一 userId 前 10 次 take 全 true，第 11 次 false（不等待）', () => {
    let t = 0;
    const bucket = new TokenBucket(30, 10, () => t);
    const results: boolean[] = [];
    for (let i = 0; i < 10; i++) results.push(bucket.take(1));
    expect(results).toEqual(Array.from({ length: 10 }, () => true));
    expect(bucket.take(1)).toBe(false);
  });

  it('不同 userId 互不影响：userId 1 耗尽后 userId 2 仍可取', () => {
    let t = 0;
    const bucket = new TokenBucket(60, 2, () => t);
    bucket.take(1);
    bucket.take(1);
    expect(bucket.take(1)).toBe(false);
    expect(bucket.take(2)).toBe(true);
  });

  it('假时钟前进 60 秒 → 按速率补充令牌恢复可取，且补充封顶不超 burst', () => {
    let t = 0;
    const bucket = new TokenBucket(60, 2, () => t); // 60 次/分钟 = 每秒 1 个
    bucket.take(1);
    bucket.take(1);
    expect(bucket.take(1)).toBe(false);
    t = 60_000; // 60 秒应补 60 个，但封顶 burst=2
    expect(bucket.take(1)).toBe(true);
    expect(bucket.take(1)).toBe(true);
    expect(bucket.take(1)).toBe(false);
  });
});
