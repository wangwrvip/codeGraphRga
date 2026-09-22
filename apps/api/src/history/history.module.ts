import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { SyncQueueService } from '../queue/sync-queue.service';
import { CommitDiffQueueService } from '../queue/commit-diff-queue.service';
import { CommitReviewQueueService } from '../queue/commit-review-queue.service';
import { HistoryController } from './history.controller';
import { HistoryService } from './history.service';

/** SyncQueueService/CommitDiffQueueService/CommitReviewQueueService 自持实例（SyncModule 未 export；BullMQ 同名 Queue 多实例安全） */
@Module({
  imports: [DbModule],
  controllers: [HistoryController],
  providers: [HistoryService, SyncQueueService, CommitDiffQueueService, CommitReviewQueueService],
})
export class HistoryModule {}
