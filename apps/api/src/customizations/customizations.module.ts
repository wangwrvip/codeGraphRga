import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { CustomizationsController } from './customizations.controller';
import { CustomizationsService } from './customizations.service';

/** 定制台账域：条目 CRUD + CSV 行导入 + 修订关联维护。零 worker 交互，纯平台库读写。 */
@Module({
  imports: [DbModule],
  controllers: [CustomizationsController],
  providers: [CustomizationsService],
})
export class CustomizationsModule {}
