import { Module } from '@nestjs/common';
import { DATA_SOURCE, dataSourceProvider } from '@kb/db';
import { SyncWorkerService } from './sync/worker.service';

@Module({
  providers: [dataSourceProvider, SyncWorkerService],
})
export class AppModule {}
