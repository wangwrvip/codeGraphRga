import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { CustomizationsController } from './customizations.controller';
import { CustomizationsService } from './customizations.service';
import { DocStorageService } from './doc-storage.service';

/** 定制台账域：条目 CRUD + CSV 行导入 + 修订关联维护 + 平台托管上传件。零 worker 交互，纯平台库读写。 */
@Module({
  imports: [DbModule],
  controllers: [CustomizationsController],
  providers: [CustomizationsService, DocStorageService],
  exports: [CustomizationsService],   // customization-entry 跨模块注入（design 决策 4：委托而非复制）
})
export class CustomizationsModule {}
