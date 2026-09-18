import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { loadPlatformConfig, QUEUE_NOTIFY, QUEUE_REVIEW_TIMEOUT } from '@kb/shared';
import { ReviewQueues } from '../src/reviews/reviews.module';

/**
 * api 请求路径上的入队**不得静默丢失**（审查 I2）。
 *
 * 事故形态：bullmq 的 `Queue.add` 在 Redis 不可达时**不抛错**——`Job.create` 先 `await queue.client`，
 * 默认 `maxRetriesPerRequest: null` 会一直退避重连（不是 reject），拿到 client 后 `addJob` 的返回值
 * 直接赋给 `job.id`，既不过期也不校验。于是 `POST /reviews/:id/transition` 会返回 200、
 * `publishResult` 一声不响地「成功」，而**结果回流通知根本没有入队**：
 * `reviews.service.ts` 的 try/catch 也抓不到（压根没抛），无重试、无审计、无告警。
 *
 * 收口口径与 `hooks.controller.ts` 一致（那里注释写着：默认选项会把命令塞进 offline queue 并退避重试，
 * Redis 抽风时要挂住数十秒才 reject；不给排队、只试一次，让故障立刻变成明确的 5xx），
 * 因此本用例断言的是「**必须抛出**」，而不是「不能挂太久」。
 *
 * 构造手法：把一个**确定没人监听**的端口（保留段 1 + 高位端口）当作 Redis。
 * 连接失败是立即的 ECONNREFUSED，不依赖外部服务状态；用例本身不需要真实 Redis，
 * 因此不加 KB_IT 门禁（在 CI/单测档位里也跑）。
 */
describe('ReviewQueues：Redis 不可达时入队必须显式抛错（不得静默成功）', () => {
  const DEAD_PORT = 6390; // 本机 Redis 在 6379；6390 无监听者

  /**
   * 建一条指向不可达端口的队列。
   *
   * 赋值 `process.env.KB_REDIS_HOST/PORT` 后**立刻**构造（不 await 任何东西）：`loadRepoEnv` 内部是
   * 防抖的（每 tick 只在事件循环空闲时真正读盘一次），紧邻的同步读取一定拿得到刚写的值；一旦中途
   * 让出事件循环，`.env` 会被重新载入并把这里的覆盖冲掉（实测症状：用例偶发地不再红）。
   * 跑完把两条变量还原，避免污染同进程的其它用例。
   */
  const withDeadRedis = async <T>(fn: (q: ReviewQueues) => Promise<T>): Promise<T> => {
    const prevHost = process.env.KB_REDIS_HOST;
    const prevPort = process.env.KB_REDIS_PORT;
    process.env.KB_REDIS_HOST = '127.0.0.1';
    process.env.KB_REDIS_PORT = String(DEAD_PORT);
    const q = new ReviewQueues();
    try {
      return await fn(q);
    } finally {
      await q.onModuleDestroy().catch(() => undefined);
      if (prevHost === undefined) delete process.env.KB_REDIS_HOST;
      else process.env.KB_REDIS_HOST = prevHost;
      if (prevPort === undefined) delete process.env.KB_REDIS_PORT;
      else process.env.KB_REDIS_PORT = prevPort;
    }
  };

  it('结果回流（QUEUE_NOTIFY）在 Redis 不可达时 reject，而不是返回一个假 job', async () => {
    await withDeadRedis(async (q) => {
      await expect(q.notify.add('notify', { projectId: 1, revisions: [1], batchId: 'b' })).rejects.toThrow(
        /Redis 不可用/,
      );
    });
  }, 30_000);

  it('取消超时提醒（QUEUE_REVIEW_TIMEOUT）同样 reject——评审结论不能因为 Redis 抽风而丢副作用', async () => {
    await withDeadRedis(async (q) => {
      await expect(q.timeout.remove('review-timeout:1:remind')).rejects.toThrow(/Redis 不可用/);
    });
  }, 30_000);

  it('两条队列名没走样（本用例的失败面锚在上面两个 add/remove 上，不是锚在空队列上）', async () => {
    await withDeadRedis(async (q) => {
      expect(q.notify.name).toBe(QUEUE_NOTIFY);
      expect(q.timeout.name).toBe(QUEUE_REVIEW_TIMEOUT);
    });
  }, 30_000);
});
