import { Module } from '@nestjs/common';
import { DATA_SOURCE, dataSourceProvider } from '@kb/db';
import { SyncWorkerService } from './sync/worker.service';
import { WatchWorkerService } from './watch/watch-worker.service';
import { ImpactWorkerService } from './impact/impact-worker.service';

/**
 * providers 只登记 Nest 能自行构造的服务（构造参数必须是可注入 token）。
 *
 * WatchProcessor（构造参数 WatchDeps）与 WatchSchedulerService（queue / PlatformConfig）
 * 的参数都不是 token：注册成 provider 会让启动期 DI 解析直接失败
 * （WatchProcessor 无装饰器元数据会被 new 成空参实例、WatchSchedulerService 的 Object 依赖无 provider）。
 * 两者由真正需要它们的 WatchWorkerService 在 onModuleInit 里装配并持有。
 *
 * ImpactProcessor（构造参数 ImpactDeps2）同理：由 ImpactWorkerService 装配并持有，这里只登记服务本身。
 */
@Module({
  providers: [dataSourceProvider, SyncWorkerService, WatchWorkerService, ImpactWorkerService],
})
export class AppModule {}
