import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';
import { NOOP_TIMEOUT_REMOVER, REVIEW_TIMEOUT_REMOVER } from './types';

/**
 * 评审域：状态流转是本模块目前唯一的写面（T13 起会加入自动建评审与超时提醒）。
 *
 * `REVIEW_TIMEOUT_REMOVER` 默认绑 no-op：队列是 T13 的职责，本任务只保留注入点，
 * T13 在提供 queue 的模块里用真实实现替换这个 provider 即可，无需改动服务。
 */
@Module({
  imports: [DbModule],
  controllers: [ReviewsController],
  providers: [
    ReviewsService,
    { provide: REVIEW_TIMEOUT_REMOVER, useValue: NOOP_TIMEOUT_REMOVER },
  ],
  exports: [ReviewsService],
})
export class ReviewsModule {}
