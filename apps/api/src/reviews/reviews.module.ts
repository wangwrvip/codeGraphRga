import { Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import { QUEUE_NOTIFY, QUEUE_REVIEW_TIMEOUT, loadPlatformConfig, type NotifyJobData, type ReviewTimeoutJobData } from '@kb/shared';
import { DbModule } from '../bootstrap/db.module';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';
import { ReviewCommentsService } from './review-comments.service';
import { ReviewFilesService } from './review-files.service';
import { REVIEW_DELEGATION_NOTIFIER, ReviewDelegationService, createReviewDelegationNotifier } from './review-delegation.service';
import { HistoryService } from '../history/history.service';
import { SyncQueueService } from '../queue/sync-queue.service';
import { CommitDiffQueueService } from '../queue/commit-diff-queue.service';
import { CommitReviewQueueService } from '../queue/commit-review-queue.service';
import { AiReviewQueueService } from '../queue/ai-review-queue.service';
import { createTimeoutRemover } from './review-timeout';
import { REVIEW_RESULT_NOTIFIER, createReviewResultNotifier } from './review-result';
import { REVIEW_TIMEOUT_REMOVER } from './types';

/**
 * 本模块自持的两条队列（`QUEUE_REVIEW_TIMEOUT` 取消 / `QUEUE_NOTIFY` 结果回流）。
 *
 * 为什么自持而不是复用 SyncModule 的 SyncQueueService：那一条是 `QUEUE_SVN_SYNC`，
 * 与评审无关。同名 Queue 多实例在 BullMQ 里是安全的（连接各自独立、Redis 侧共享同一份
 * 键），`HistoryModule` 对 `SyncQueueService` 就是这么做的。生命周期归本模块（onModuleDestroy 关闭）。
 */
@Injectable()
export class ReviewQueues implements OnModuleDestroy {
  readonly timeout: Queue<ReviewTimeoutJobData>;
  readonly notify: Queue<NotifyJobData>;

  constructor() {
    const cfg = loadPlatformConfig(process.cwd());
    const connection = { host: cfg.redis.host, port: cfg.redis.port };
    // fail-fast（同 hooks.controller 口径）：默认选项会把命令塞进 offline queue 并退避重试，
    // Redis 抽风时 `Queue.add` **不抛错**——`Job.create` 先 await queue.client，默认
    // `maxRetriesPerRequest: null` 会一直退避重连而不是 reject，拿到 client 后 `addJob` 的返回值
    // 直接当 job.id，既不过期也不校验。于是 `POST /reviews/:id/transition` 返回 200、结果回流通知
    // 却根本没入队，而 reviews.service 的 try/catch 抓不到（没抛）。
    //
    // 这里用**连接探针**而不是只靠 ioredis 的 `enableOfflineQueue/maxRetriesPerRequest`：
    // 在无监听端口的实测里，那两个选项能让 `add` 永久挂起（30s 仍未 settle）而不是 reject——
    // 「挂住数十秒」同样不是可用信号，还与 hooks 的注释口径相反。探针用
    // 「不允许排队 + 只试一次」的短超时连接先 ping，ping 不过就**直接抛**，
    // 让故障立刻变成显式失败 ⇒ 被 reviews.service 记成告警，而不是一次静默 200。
    this.timeout = withFailFastRedis(new Queue(QUEUE_REVIEW_TIMEOUT, { connection }), connection);
    this.notify = withFailFastRedis(new Queue(QUEUE_NOTIFY, { connection }), connection);
  }

  async onModuleDestroy(): Promise<void> {
    const closing = [this.timeout.close(), this.notify.close()];
    // BullMQ 5.81.5 在连接仍处于 initializing 时 close() 会同步 disconnect 并在 finally
    // 移除 connection 上全部监听者；随后 init() 的 rejection 在构造器的 catch 中执行
    // `emit('error')`，因监听者已被移除会抛错成为 unhandled rejection（Node 默认会终止进程）。
    // close() 的 initializing 分支没有 await，两处 close 调用同步返回后立刻补一个空 error
    // 监听，让这次 rejection 被安静吸收；正常 ready 分支会在 close 内 await 并清理监听，无副作用。
    for (const q of [this.timeout, this.notify]) {
      const conn = (q as unknown as { connection: { on: (event: 'error', listener: () => void) => void } })
        .connection;
      conn.on('error', () => undefined);
    }
    await Promise.all(closing);
  }
}

/**
 * fail-fast 的 Redis 连接探针（Redis 可用时是零开销：一次 ping 后连接即关闭）。
 *
 * 为什么要探针而不是只配 ioredis 选项：`Queue.add` / `Queue.remove` 在 Redis 不可达时
 * **既不抛也不返回失败**（bullmq 的 `Job.create` 把 `addJob` 的返回值直接当 job.id），
 * 而这些命令的 reject 时点取决于 ioredis 自身的连接策略——实测在无监听端口下会长时间不 settle，
 * 让「Redis 不可用」表现为请求挂住，而不是错误。这里在**每次**命令前先做一次有界探活，
 * 探活失败（连接错误 / 总超时 / ping 无响应）→ 直接抛一个说得清原因的错误。
 *
 * 探针连接自己带 `maxRetriesPerRequest: 0` + `retryStrategy: () => null`，
 * 因此它绝不会像默认策略那样无限退避；且它有 `error` 监听者（无监听者的 'error' 会打挂进程）。
 *
 * **有界性靠的是外面那层总超时，不能只靠 ioredis 的选项**——`connectTimeout` 在
 * `ioredis@5.11.1` 里**根本没传给 socket**：`StandaloneConnector.connect()` 的
 * `net.createConnection()` 只装了 `port`/`host`/`family`/`tls`（`built/connectors/StandaloneConnector.js:54`），
 * 而 `connect()` 又在 `process.nextTick` 里就 `resolve(this.stream)`、**不等 `ready`**。
 * 于是「TCP 连得上但 Redis 握手不完成」（Redis 被 SIGSTOP/长 GC、中间是只收不转发的代理或防火墙）
 * 时 `connect()` 与 `ping()` 都会**永不 settle**，单独 race 任何一个都是无界的。
 * 因此这里把 `connect()` **和** `ping()` 一起塞进同一个总超时里，并让 `disconnect()` 走在
 * 同步的清理路径上（见下面的注释）。
 */
const REDIS_PROBE_TIMEOUT_MS = 300;

function withFailFastRedis<T extends Queue>(
  queue: T,
  connection: { host: string; port: number },
): T {
  const probe = async (): Promise<void> => {
    const { default: Redis } = await import('ioredis');
    const client = new Redis({
      host: connection.host,
      port: connection.port,
      maxRetriesPerRequest: 0,
      connectTimeout: REDIS_PROBE_TIMEOUT_MS,
      retryStrategy: () => null,
      lazyConnect: true,
    });
    // 无监听者的 'error' 事件会终止进程：探活失败正是预期的分支，兜住它
    client.on('error', () => undefined);
    let timer: NodeJS.Timeout | undefined;
    try {
      // 总超时**包住 connect + ping 两段**：任何一段不 settle 都不能让探针无界。
      // 注意 `await client.connect()` 不能放在 race 外面——那正是本 change 最初的无界点。
      await Promise.race([
        (async () => {
          await client.connect();
          await client.ping();
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis ping 超时')), REDIS_PROBE_TIMEOUT_MS);
        }),
      ]);
    } catch (e) {
      throw new Error(`Redis 不可用（${connection.host}:${connection.port}）：${(e as Error).message}`);
    } finally {
      clearTimeout(timer);
      // `disconnect()` 在 ioredis@5.11.1 里是**同步**的：只清 reconnectTimeout 并调
      // `connector.disconnect()`（`stream.end()` + 一个 `disconnectTimeout` 后 destroy 的兜底定时器），
      // 没有 await 点。已实测：对未 ready（status==='connect'）的 client 返回 undefined、不抛，
      // 且调用后 pending 命令立刻以 `Connection is closed.` 收尾。所以它不会把
      // 已判定失败/超时的路径继续挂住——**不要**给它加 await 或 `void`（异步化反而会让
      // 清理脱离这条同步路径，并在 client 可能已损坏时引入新的挂起点）。
      client.disconnect();
    }
  };

  // 只包「会静默丢结果」的入口：`add`（入队）与 `remove`（撤销超时提醒）
  for (const method of ['add', 'remove'] as const) {
    const original = queue[method].bind(queue) as (...args: unknown[]) => Promise<unknown>;
    Object.defineProperty(queue, method, {
      configurable: true,
      writable: true,
      value: async (...args: unknown[]) => {
        await probe();
        return original(...args);
      },
    });
  }
  return queue;
}

/**
 * 评审域：状态流转 + 终态副作用（T13 起补上真实队列实现）。
 *
 * `REVIEW_TIMEOUT_REMOVER` / `REVIEW_RESULT_NOTIFIER` 在这里**从 no-op 替换成真实实现**：
 * 前者按 3 段 jobId 把 remind 与 escalate 两个延迟任务都移除，后者把结果回流投进
 * `QUEUE_NOTIFY`（api 侧不做渠道推送，见 review-result.ts 的文件头）。
 * 两个 provider 都导出，便于集成用例直接断言「装配的是真实现」而不是只看行为。
 */
@Module({
  imports: [DbModule],
  controllers: [ReviewsController],
  providers: [
    ReviewsService,
    ReviewCommentsService,
    // 评审页变更文件列表/单文件 diff 的读取面（读 review_files，回退走 HistoryService）
    ReviewFilesService,
    // 评审转派（review-delegation）的写面 + 候选选人面；通知器同样投 QUEUE_NOTIFY（direct 载荷）
    ReviewDelegationService,
    {
      provide: REVIEW_DELEGATION_NOTIFIER,
      useFactory: (q: ReviewQueues) => createReviewDelegationNotifier(q.notify),
      inject: [ReviewQueues],
    },
    ReviewQueues,
    {
      provide: REVIEW_TIMEOUT_REMOVER,
      useFactory: (q: ReviewQueues) => createTimeoutRemover(q.timeout),
      inject: [ReviewQueues],
    },
    {
      provide: REVIEW_RESULT_NOTIFIER,
      // 评审结果报告邮件的注入配置在这里定格（构造期读一次，与其它处理器同款）：
      // KB_SVN_AUTHOR_EMAIL_DOMAIN 空/未配置 = 规则邮箱直发整体关闭，走现状平台账号映射。
      useFactory: (q: ReviewQueues, ds: DataSource) =>
        createReviewResultNotifier(ds, q.notify, {
          authorEmailDomain: process.env.KB_SVN_AUTHOR_EMAIL_DOMAIN,
          webBaseUrl: loadPlatformConfig(process.cwd()).webBaseUrl,
        }),
      inject: [ReviewQueues, DATA_SOURCE],
    },

    // 评审详情要回该 revision 的 diff（GET /reviews/:id/diff），直接注入既有的 HistoryService——
    // **不改 `apps/api/src/history/*`**。HistoryModule 没有 exports 段（HistoryService 不在其对外面），
    // 所以这里像 HistoryModule 对 SyncQueueService 那样**自持实例**：BullMQ 同名 Queue 多实例安全
    // （连接各自独立、Redis 侧共享键）。生命周期不归本模块管（SyncQueueService 自带 OnModuleDestroy）。
    // CommitDiffQueueService 是 HistoryService 重写后的第三个依赖（diff 按需落库的入队面），
    // CommitReviewQueueService 是第四个（历史页「加入评审」的入队面）——同款自持
    // （review-files 的 diff 回退路径会走到前者）。**漏列任何一个容器启动即 DI 崩**，
    // 宿主单测不过 Nest 容器装配测不出来（CommitDiffQueueService 漏列的实际事故教训）。
    // AiReviewQueueService 是 ReviewsService 的依赖（评审页「重新初审」的入队面），同款自持。
    HistoryService,
    SyncQueueService,
    CommitDiffQueueService,
    CommitReviewQueueService,
    AiReviewQueueService,
  ],
  exports: [ReviewsService, ReviewQueues, REVIEW_TIMEOUT_REMOVER, REVIEW_RESULT_NOTIFIER, REVIEW_DELEGATION_NOTIFIER],
})
export class ReviewsModule {}
