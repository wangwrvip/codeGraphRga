import { Module } from '@nestjs/common';
import { DATA_SOURCE, dataSourceProvider } from '@kb/db';
import { SyncWorkerService } from './sync/worker.service';
import { WatchWorkerService } from './watch/watch-worker.service';
import { ImpactWorkerService } from './impact/impact-worker.service';
import { NotifyWorkerService } from './notify/notify-worker.service';
import { ReviewWorkerService } from './review/review-worker.service';

/**
 * providers 只登记 Nest 能自行构造的服务（构造参数必须是可注入 token）。
 *
 * WatchProcessor（构造参数 WatchDeps）与 WatchSchedulerService（queue / PlatformConfig）
 * 的参数都不是 token：注册成 provider 会让启动期 DI 解析直接失败
 * （WatchProcessor 无装饰器元数据会被 new 成空参实例、WatchSchedulerService 的 Object 依赖无 provider）。
 * 两者由真正需要它们的 WatchWorkerService 在 onModuleInit 里装配并持有。
 *
 * ImpactProcessor（构造参数 ImpactDeps2）同理：由 ImpactWorkerService 装配并持有，这里只登记服务本身。
 *
 * NotifyWorkerService（渠道装配 + `QUEUE_NOTIFY` 消费者）在 T9/T10 被通知编排消费；它按项目读
 * notification_channels 行、用进程主密钥解密后交给 shared 的 createChannels 装配，并在 onModuleInit
 * 里装配 NotifyProcessor 与 Worker（`channelsOf` 就是它自己的 channelsFor，不写第二份渠道装配）。
 * 渠道实现本体在 @kb/shared，api 与 worker 共用一份。
 *
 * ReviewWorkerService（T13）同理：装配 ReviewProcessor / TimeoutProcessor 并持有
 * `QUEUE_REVIEW`（自动建评审，消费端从 T13 起才存在）与 `QUEUE_REVIEW_TIMEOUT`（超时提醒）
 * 两条队列的消费者。它把 `channelsOf` 接到 NotifyWorkerService.channelsFor——渠道装配仍只有一份。
 */
@Module({
  providers: [
    dataSourceProvider,
    SyncWorkerService,
    WatchWorkerService,
    ImpactWorkerService,
    NotifyWorkerService,
    ReviewWorkerService,
  ],
})
export class AppModule {}
