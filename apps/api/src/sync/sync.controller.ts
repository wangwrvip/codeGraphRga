import { Controller, Get, HttpCode, HttpStatus, Inject, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { SyncEventViewDto } from '@kb/shared';
import { Roles } from '../auth/roles.decorator';
import { ProjectAccessGuard } from '../projects/access.guard';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { SyncQueueService } from '../queue/sync-queue.service';

@Controller('admin/projects')
@Roles('admin')
export class SyncController {
  constructor(
    private readonly queue: SyncQueueService,
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}

  @Post(':id/import')
  @HttpCode(HttpStatus.ACCEPTED)   // 202：触发即返，进度走状态与 sync_events
  async import(@Param('id', ParseIntPipe) id: number) {
    return { jobId: await this.queue.enqueueSync(id, 'auto') };
  }

  @Post(':id/sync')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async sync(@Param('id', ParseIntPipe) id: number) {
    return { jobId: await this.queue.enqueueSync(id, 'auto') };
  }

  @Post(':id/reindex')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async reindex(@Param('id', ParseIntPipe) id: number) {
    return { jobId: await this.queue.enqueueSync(id, 'reindex') };
  }

  @Get(':id/events')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  async events(@Param('id', ParseIntPipe) id: number, @Query('limit') limit = '100'): Promise<SyncEventViewDto[]> {
    const n = Math.max(1, Math.min(500, Math.trunc(Number(limit) || 100)));   // M-2：钳位 [1,500]，负数/小数不再 500
    const rows = await this.ds.query(
      `SELECT id, kind, status, detail, created_at FROM sync_events WHERE project_id=$1 ORDER BY id DESC LIMIT $2`,
      [id, n],
    );
    return rows.map((r: Record<string, unknown>) => ({
      id: r.id as number, kind: r.kind as string, status: r.status as string,
      detail: r.detail, createdAt: new Date(r.created_at as string).toISOString(),
    }));
  }
}
