import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { ChannelsController } from './channels.controller';
import { ChannelsService } from './channels.service';
import { ChannelTestRunner } from './channel-test.runner';
import { NotificationsService } from './notifications.service';

/**
 * 通知域：渠道配置读写（admin）+ 测试发送 + 站内信写入面。
 *
 * 渠道实现本体在 @kb/shared（api 与 worker 共用一份）；本模块只做配置存取与编排，
 * 不持有任何渠道专有逻辑。读取面（通知中心）在 T16，落在同一模块下追加即可。
 */
@Module({
  imports: [DbModule],
  controllers: [ChannelsController],
  providers: [ChannelsService, NotificationsService, ChannelTestRunner],
  exports: [NotificationsService, ChannelsService],
})
export class NotificationsModule {}
