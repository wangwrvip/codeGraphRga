import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { ReviewsModule } from '../reviews/reviews.module';
import { ChannelsController } from './channels.controller';
import { ChannelsService } from './channels.service';
import { ChannelTestRunner } from './channel-test.runner';
import { NotificationsCenterController } from './notifications-center.controller';
import { NotificationsService } from './notifications.service';
import { ReviewRoutesController } from './review-routes.controller';
import { ReviewRoutesService } from './review-routes.service';

/**
 * 通知域：渠道配置读写（admin）+ 测试发送 + 站内信写入面 + 评审路由规则（admin）+ 通知中心读取面。
 *
 * 渠道实现本体在 @kb/shared（api 与 worker 共用一份）；本模块只做配置存取与编排，
 * 不持有任何渠道专有逻辑。站内信的读取面（通知中心，T16）与写入面同挂本模块：
 * 读写共用 `NotificationsService` 的同一份行语义（列宽防御、level 取值），分开会各自漂移。
 * 评审路由（T13）挂在这里而不是 reviews 域：它服务的是**通知/指派**这条链路，
 * 且 admin 子资源与 channels 同挂在 `admin/projects` 下。
 */
@Module({
  // ReviewsModule 提供 QUEUE_NOTIFY 的 fail-fast 生产者（ReviewQueues），
  // 通知中心「重发」复用它入队，不再自建第二条队列实现。
  imports: [DbModule, ReviewsModule],
  controllers: [ChannelsController, ReviewRoutesController, NotificationsCenterController],
  providers: [ChannelsService, NotificationsService, ChannelTestRunner, ReviewRoutesService],
  exports: [NotificationsService, ChannelsService],
})
export class NotificationsModule {}
