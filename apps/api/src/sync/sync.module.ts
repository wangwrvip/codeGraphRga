import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { SyncQueueService } from '../queue/sync-queue.service';
import { SyncController } from './sync.controller';

@Module({ imports: [DbModule], controllers: [SyncController], providers: [SyncQueueService] })
export class SyncModule {}
