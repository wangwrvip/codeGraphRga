import { Module } from '@nestjs/common';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { DbModule } from '../bootstrap/db.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [DbModule],
  controllers: [SearchController],
  providers: [SearchService, CodegraphQueryClient],
})
export class SearchModule {}
