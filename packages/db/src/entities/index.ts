import { CommitEntity } from './commit.entity';
import { NotificationChannelEntity } from './notification-channel.entity';
import { NotificationEntity } from './notification.entity';
import { ProductEntity } from './product.entity';
import { ProjectEntity } from './project.entity';
import { ReviewCommentEntity } from './review-comment.entity';
import { ReviewRouteEntity } from './review-route.entity';
import { ReviewEntity } from './review.entity';
import { SessionEntity } from './session.entity';
import { SubscriptionEntity } from './subscription.entity';
import { SyncEventEntity } from './sync-event.entity';
import { UserNotifyPrefEntity } from './user-notify-pref.entity';
import { UserEntity } from './user.entity';

export const entities = [
  UserEntity,
  ProductEntity,
  ProjectEntity,
  SyncEventEntity,
  CommitEntity,
  SessionEntity,
  NotificationChannelEntity,
  SubscriptionEntity,
  UserNotifyPrefEntity,
  NotificationEntity,
  ReviewEntity,
  ReviewCommentEntity,
  ReviewRouteEntity,
];
export {
  CommitEntity,
  NotificationChannelEntity,
  NotificationEntity,
  ProductEntity,
  ProjectEntity,
  ReviewCommentEntity,
  ReviewEntity,
  ReviewRouteEntity,
  SessionEntity,
  SubscriptionEntity,
  SyncEventEntity,
  UserEntity,
  UserNotifyPrefEntity,
};
