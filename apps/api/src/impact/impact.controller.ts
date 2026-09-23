import { Controller, Get, Inject, Param, ParseIntPipe, UseGuards } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '@kb/db';
import { getProjectRow } from '../common/project-row';
import { ProjectAccessGuard } from '../projects/access.guard';
import { ImpactService } from './impact.service';

/**
 * 登录可读（不加 @Public()/@Roles()，由全局 SessionsGuard 保护；本接口无管理员语义）。
 * 路径与 HistoryController 同挂 `projects`，但方法级路径不同（`.../impact` 后缀），无冲突。
 */
@Controller('projects')
@UseGuards(ProjectAccessGuard)
export class ImpactController {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly impact: ImpactService,
  ) {}

  /** 项目不存在 → 404（复用公共读行，与 browse/search/history 同口径） */
  @Get(':id/commits/:rev/impact')
  async commitImpact(@Param('id', ParseIntPipe) id: number, @Param('rev', ParseIntPipe) rev: number) {
    await getProjectRow(this.ds, id);
    return this.impact.getCommitImpact(id, rev);
  }
}
