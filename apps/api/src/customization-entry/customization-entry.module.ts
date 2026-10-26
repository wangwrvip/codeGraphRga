import { Module } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { CustomizationsModule } from '../customizations/customizations.module';
import { CustomizationEntryController } from './customization-entry.controller';
import { CustomizationEntryService } from './customization-entry.service';

/** 定制录入员面：型号→项目解析 + 归属注入；条目写路径全部委托 CustomizationsService（design 决策 4）。 */
@Module({
  imports: [DbModule, CustomizationsModule],
  controllers: [CustomizationEntryController],
  providers: [CustomizationEntryService],
})
export class CustomizationEntryModule {}
