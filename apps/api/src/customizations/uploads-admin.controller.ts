import { Controller, Post } from '@nestjs/common';
import { Roles } from '../auth/roles.decorator';
import { CustomizationsService } from './customizations.service';
import type { SweepReport } from './doc-storage.service';

/** uploads 运维面（design §6）：admin 手动触发孤儿清扫。启动时 CustomizationsModule 已惰性扫过一次
 *  （不阻塞 listen）；本端点供管理员按需重扫/查看回报。不写审计——回报即结果。 */
@Controller('admin/uploads')
@Roles('admin')
export class UploadsAdminController {
  constructor(private readonly svc: CustomizationsService) {}

  @Post('sweep')
  sweep(): Promise<SweepReport> {
    return this.svc.sweepOrphanDocs();
  }
}
