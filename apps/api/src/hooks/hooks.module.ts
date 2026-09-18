import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { HooksController } from './hooks.controller';

/** svn post-commit webhook：只写唤醒键，不依赖 queue/worker 侧的服务 */
@Module({ imports: [DbModule], controllers: [HooksController] })
export class HooksModule {}
