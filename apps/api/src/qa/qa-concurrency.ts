import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { logWarn } from '@kb/shared';

/**
 * §5.6 QA 并发护栏：全局并发上限（KB_QA_MAX_CONCURRENT，默认 4）+ 单用户并发 1。
 * 进程内信号量语义（SSE 长连接 + session 态，不依赖 nginx 限流区）。
 * 控制器必须在 SSE flush 之前调用 acquire：抛出的是普通 HttpException(429)，
 * Nest 走正常 JSON 错误响应，客户端绝不会收到半截事件流。
 */
@Injectable()
export class QaConcurrency {
  private globalInFlight = 0;
  private readonly perUserInFlight = new Map<number, number>();

  constructor(private readonly maxGlobal: number) {}

  /**
   * 全局超 maxGlobal 或该用户已有在途 → 抛 HttpException(429)；否则占位并返回 release()。
   * release 幂等（重复调用只归还一次），同时归还全局与单用户两个额度。
   */
  acquire(userId: number): () => void {
    const perUser = this.perUserInFlight.get(userId) ?? 0;
    if (this.globalInFlight >= this.maxGlobal || perUser >= 1) {
      logWarn(
        'qa',
        `QA 并发拒绝（429）：用户 ${userId}（全局 ${this.globalInFlight}/${this.maxGlobal} 在途` +
          `${perUser >= 1 ? '，该用户已有在途请求' : ''}）`,
      );
      throw new HttpException('当前问答请求过多，请稍后再试', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.globalInFlight += 1;
    this.perUserInFlight.set(userId, (this.perUserInFlight.get(userId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.globalInFlight -= 1;
      const rest = (this.perUserInFlight.get(userId) ?? 1) - 1;
      if (rest <= 0) this.perUserInFlight.delete(userId);
      else this.perUserInFlight.set(userId, rest);
    };
  }
}
