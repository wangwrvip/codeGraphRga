import { describe, expect, it } from 'vitest';
import { HttpException } from '@nestjs/common';
import { QaConcurrency } from './qa-concurrency';

/**
 * §5.6 并发护栏：全局并发上限（默认 4，超出 429）+ 单用户并发 1（同用户第二个在途请求 429）。
 * 语义边界：acquire 失败必须抛 HttpException(429)（控制器在 SSE flush 之前调用，失败时
 * Nest 走正常 JSON 错误响应，而不是半截事件流）；release 幂等且归还需要全局与单用户两个额度。
 */

/** 期望 429 的断言收口：错误类型与状态码一次验清 */
function expectRejected(fn: () => unknown): void {
  expect(() => fn()).toThrow(HttpException);
  try {
    fn();
  } catch (e) {
    expect((e as HttpException).getStatus()).toBe(429);
  }
}

describe('QaConcurrency', () => {
  it('全局 max=4：4 个不同用户 acquire 全成功，第 5 个抛 429', () => {
    const guard = new QaConcurrency(4);
    const releases = [1, 2, 3, 4].map((userId) => guard.acquire(userId));
    expect(releases).toHaveLength(4);
    expect(releases.every((r) => typeof r === 'function')).toBe(true);
    expectRejected(() => guard.acquire(5));
    for (const release of releases) release();
  });

  it('单用户并发 1：同用户第二个 acquire 抛 429（其他用户不受影响）', () => {
    const guard = new QaConcurrency(4);
    guard.acquire(7);
    expectRejected(() => guard.acquire(7));
    // 其他用户不受该用户占位影响（全局 1/4，还有余量）
    const other = guard.acquire(8);
    expect(typeof other).toBe('function');
    other();
  });

  it('release 后可再 acquire', () => {
    const guard = new QaConcurrency(1);
    const release = guard.acquire(1);
    expectRejected(() => guard.acquire(2));
    release();
    // 全局槽位与单用户额度都已归还：原用户与其他用户都能再进入
    expect(typeof guard.acquire(1)).toBe('function');
  });
});
