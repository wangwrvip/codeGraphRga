import { Controller, Get, HttpCode, HttpException, HttpStatus, Inject, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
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
    await this.assertEnabled(id);
    return { jobId: await this.queue.enqueueSync(id, 'auto') };
  }

  @Post(':id/sync')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async sync(@Param('id', ParseIntPipe) id: number) {
    await this.assertEnabled(id);
    return { jobId: await this.queue.enqueueSync(id, 'auto') };
  }

  @Post(':id/reindex')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  async reindex(@Param('id', ParseIntPipe) id: number) {
    await this.assertEnabled(id);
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

  /**
   * project-disable：停用项目拒绝一切**人主动触发**的同步（导入/同步/重建索引）。
   *
   * 为什么在 controller 而不是 enqueueSync：`history.service.ts` 的**滞后回源**（读路径）也调
   * `enqueueSync`，且那里写作 `void …enqueueSync(…).catch(() => undefined)` —— 闸门放进去抛出的异常会被
   * `.catch` 吞掉：读路径于是**静默零入队却仍回 `syncing: true`**（对响应撒谎），而不是产生 409；
   * 该读路径的停用语义已由 D9 守卫单独管辖，且队列基元不该承载业务策略 ⇒ 闸门留在三个「人主动触发」入口。
   * 为什么 409 而不是 403：既有冲突族先例（「项目索引未就绪」「项目 slug 已存在」皆 CONFLICT），
   * 且 admin 自己触发也会被拒 ⇒ 真相是冲突状态，不是「换个人就能做」。
   * ⚠ 将来新增「人主动触发同步」的写接口，必须同样加闸（测试钉住现有三处）。
   */
  private async assertEnabled(id: number): Promise<void> {
    const row = (await this.ds.query('SELECT disabled_at FROM projects WHERE id=$1', [id]))[0];
    if (row?.disabled_at) {
      throw new HttpException('项目已停用，无法触发同步；请先恢复', HttpStatus.CONFLICT);
    }
  }
}
