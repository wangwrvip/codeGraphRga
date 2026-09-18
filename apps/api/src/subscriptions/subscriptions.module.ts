import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { NotifyPrefsController, SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';

/**
 * 订阅与用户通知偏好域（design §3.3）。
 *
 * 两个控制器（`/subscriptions` 与 `/me/notify-prefs`）共用同一个服务：它们操作的是同一份
 * 「我关心什么、怎么找我」的设置，拆成两个服务只会让 userId 的归属语义分叉。
 * 与 NotificationsModule 分开的原因：那条是项目级渠道配置（admin 专属），这里是个人设置（登录可用）。
 */
@Module({
  imports: [DbModule],
  controllers: [SubscriptionsController, NotifyPrefsController],
  providers: [SubscriptionsService],
  exports: [SubscriptionsService],
})
export class SubscriptionsModule {}
