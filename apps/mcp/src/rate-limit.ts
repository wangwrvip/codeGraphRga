/**
 * 进程内令牌桶限流（T11，按 userId）。
 * 已知边界（计划 §6.2）：只在单进程内存中计数——多副本部署各自计数、进程重启清零。
 * 语义：桶初始满（burst 个令牌），按恒定速率（ratePerMin/60 每秒）补充，封顶 burst；
 * take 不等待——有令牌则扣 1 返回 true，无令牌立即返回 false。
 */
interface BucketState {
  /** 当前令牌数（可为小数：按流逝时间线性补充） */
  tokens: number;
  /** 上次补充计算的时钟时刻（ms） */
  lastMs: number;
}

export class TokenBucket {
  private readonly buckets = new Map<number, BucketState>();

  constructor(
    private readonly ratePerMin: number,
    private readonly burst: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** 取一个令牌：成功 true；超限 false（不等待）。key 为 userId——限流按身份，不按令牌。 */
  take(key: number): boolean {
    const nowMs = this.now();
    let state = this.buckets.get(key);
    if (!state) {
      state = { tokens: this.burst, lastMs: nowMs };
      this.buckets.set(key, state);
    } else {
      const elapsedSec = Math.max(0, nowMs - state.lastMs) / 1000;
      state.tokens = Math.min(this.burst, state.tokens + (elapsedSec * this.ratePerMin) / 60);
      state.lastMs = nowMs;
    }
    if (state.tokens >= 1) {
      state.tokens -= 1;
      return true;
    }
    return false;
  }
}
