import 'reflect-metadata';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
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

  /**
   * 探针的「有界」不能只在「端口拒连」这一种故障下成立（复查 N2）。
   *
   * `ECONNREFUSED` 是**立即**失败：端口没人监听时内核直接回 RST，探针秒退。所以上面三条用例
   * 即便探针完全无界也照样是绿的——它们覆盖不到「TCP 能连上、但 Redis 握手不完成」，
   * 而这恰恰是生产里更常见的形态：Redis 被 SIGSTOP / 长 GC 卡住、中间是「接受连接但不转发」
   * 的代理或防火墙、指向已僵死的端口转发。
   *
   * 那个形态下 ioredis 的两处语义让**原实现无界**（`ioredis@5.11.1`，已核源码）：
   *   1. `connectTimeout` 根本没传给 socket——`StandaloneConnector.connect()` 里
   *      `net.createConnection()` 的 options 只装了 `port`/`host`/`family`/`tls`
   *      （`built/connectors/StandaloneConnector.js:54`）⇒ 这个选项形同虚设，TCP 握手可以无限等。
   *   2. `connect()` 在 `process.nextTick` 里就 `resolve(this.stream)`，**并不等 `ready`**；
   *      而 ioredis 上层要等 `ready` 才放行命令 ⇒ 此形态下 `client.ping()` 永不 settle。
   * 于是原来那句 `Promise.race([client.ping(), setTimeout(...)])` 的超时分支**执行不到**，
   * `await client.connect()` 与 ping 一起永久挂住 ⇒ 探针无界 ⇒ `POST /reviews/:id/transition`
   * 挂住而不是返回 5xx，正是本次修复要消灭的 fail-mode。
   *
   * 本用例就是那个构造：起一个**接受连接但不回任何字节**的 TCP server 冒充 Redis。
   * 这里不复用 `withDeadRedis`——它写死 DEAD_PORT；改为把探针指向这个黑洞端口。
   */
  describe('探针必须有界：TCP 可连但不回 Redis 握手时不得挂住', () => {
    /** 黑洞 server：accept 后什么都不回（不写 PING 的 +PONG，也不发 hello） */
    const blackhole = async (): Promise<{ port: number; close: () => Promise<void> }> => {
      const accepted: Socket[] = [];
      const server: Server = createServer((sock) => accepted.push(sock));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const port = (server.address() as { port: number }).port;
      return {
        port,
        // 必须把已 accept 的 socket 一并销毁：否则 server.close() 永不回调，用例自己会挂住
        close: () =>
          new Promise<void>((resolve) => {
            for (const s of accepted) s.destroy();
            server.close(() => resolve());
          }),
      };
    };

    /**
     * 探针允许的**总**耗时上限。取值依据：探针自身的超时是 300ms，这里给 4 倍余量，
     * 仍然**远小于** vitest 默认 5s——因此「挂住」会先撞上这个闸而不是被 vitest 兜底，
     * 失败信息也就说得清是「无界挂起」而不是「断言不符」。
     *
     * 注：`300` 对应的生产常量 `REDIS_PROBE_TIMEOUT_MS` 是 `reviews.module.ts` 的模块私有
     * 常量（未导出），故此处按其量级独立取值；生产侧若调整它，本闸应同步调整。
     * 4 倍余量是为重载宿主留的：若调度停顿吃掉了余量，用例会误报「无界挂起」。
     */
    const BOUND_MS = 1_200;

    /** 有界地等一个 promise：超时即抛出**能说明是无界挂起**的错误，而不是含糊的断言失败 */
    const settleWithin = async <T>(p: Promise<T>, what: string): Promise<T> => {
      let timer: NodeJS.Timeout | undefined;
      const bound = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`无界挂起：${what} 在 ${BOUND_MS}ms 内没有 settle（探针的境界限失效）`)),
          BOUND_MS,
        );
      });
      try {
        return await Promise.race([p, bound]);
      } finally {
        clearTimeout(timer);
      }
    };

    /**
     * 与 `withDeadRedis` 同款：覆盖 env 后**立刻**同步构造（`loadRepoEnv` 是防抖的，
     * 中途让出事件循环会被 .env 重新载入冲掉覆盖），跑完还原。
     */
    const withBlackholeRedis = async <T>(fn: (q: ReviewQueues) => Promise<T>): Promise<T> => {
      const hole = await blackhole();
      const prevHost = process.env.KB_REDIS_HOST;
      const prevPort = process.env.KB_REDIS_PORT;
      process.env.KB_REDIS_HOST = '127.0.0.1';
      process.env.KB_REDIS_PORT = String(hole.port);
      const q = new ReviewQueues();
      try {
        return await fn(q);
      } finally {
        // onModuleDestroy 会 close 两条 bullmq 队列；对黑洞端口同样可能有界性问题，
        // 因此也加闸——清理失败不该把用例的结论从「探针无界」歪成「清理挂住」
        await settleWithin(q.onModuleDestroy().catch(() => undefined), 'onModuleDestroy').catch(() => undefined);
        if (prevHost === undefined) delete process.env.KB_REDIS_HOST;
        else process.env.KB_REDIS_HOST = prevHost;
        if (prevPort === undefined) delete process.env.KB_REDIS_PORT;
        else process.env.KB_REDIS_PORT = prevPort;
        await hole.close();
      }
    };

    afterEach(() => {
      // 防御性兜底：万一某个用例没走到 finally，别把还原漏掉
      delete process.env.KB_REDIS_HOST;
      delete process.env.KB_REDIS_PORT;
    });

    it('add 在有限时间内 reject（而不是无界挂住）', async () => {
      await withBlackholeRedis(async (q) => {
        await expect(
          settleWithin(
            q.notify.add('notify', { projectId: 1, revisions: [1], batchId: 'bh' }),
            'notify.add',
          ),
        ).rejects.toThrow(/Redis 不可用/);
      });
    }, 20_000);

    it('remove 在有限时间内 reject（取消超时提醒同样不能挂住）', async () => {
      await withBlackholeRedis(async (q) => {
        await expect(
          settleWithin(q.timeout.remove('review-timeout:1:remind'), 'timeout.remove'),
        ).rejects.toThrow(/Redis 不可用/);
      });
    }, 20_000);
  });
});
