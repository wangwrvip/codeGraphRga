import { Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { DbModule } from '../bootstrap/db.module';
import { CustomizationsController } from './customizations.controller';
import { CustomizationsService } from './customizations.service';
import { DocStorageService } from './doc-storage.service';
import { UploadsAdminController } from './uploads-admin.controller';
import { DocAcceptController } from './doc-accept.controller';

/** 定制台账域：条目 CRUD + CSV 行导入 + 修订关联维护 + 平台上传件（customization-docs）。
 *  零 worker 交互，纯平台库读写。启动惰性孤儿清扫（module 生命周期钩子，main.ts 不动）：
 *  不阻塞 listen，失败仅 log（design §7）。 */
@Module({
  imports: [DbModule],
  controllers: [CustomizationsController, UploadsAdminController, DocAcceptController],
  providers: [CustomizationsService, DocStorageService],
  exports: [CustomizationsService],   // customization-entry 跨模块注入（design 决策 4：委托而非复制）
})
export class CustomizationsModule implements OnApplicationBootstrap {
  private readonly logger = new Logger(CustomizationsModule.name);
  constructor(private readonly svc: CustomizationsService) {}

  onApplicationBootstrap(): void {
    void this.svc.sweepOrphanDocs()
      .then((r) => this.logger.log(`上传件清扫：scanned=${r.scannedFiles} deleted=${r.deletedFiles} prunedDirs=${r.prunedDirs} stagingCleaned=${r.stagingCleaned}${r.stoppedEarly ? '（保险丝触发，下轮继续）' : ''}`))
      .catch((e) => this.logger.warn(`上传件清扫失败（下轮再试）：${(e as Error).message}`));
  }
}
