import { Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../auth/roles.decorator';
import { NotificationsService, type NotificationPage } from './notifications.service';

/** GET /notifications 的查询串。全部字段可选且可能乱填，钳位在服务层（非法回落默认，不抛 400） */
interface ListNotificationsQueryDto {
  page?: string;
  pageSize?: string;
  unreadOnly?: string;
}

/**
 * 通知中心（design §3.6 的站内信兜底落地页）：站内信的**读取与已读**面。
 *
 * 站内信写入面在 `NotificationsService`（T8，委托 `@kb/shared`），本控制器只读不写通知内容——
 * 「已读」改的是本人行的 `read_at`，不改内容，故不构成第二个写入面。
 *
 * 越权防线（本文件是唯一入口）：用户 id **只**取自 `req.session.userId`。查询串/请求体里的
 * `userId` 一律不读——接口上根本不存在「读他人通知 / 标记他人已读」的表达能力。
 *
 * 权限：**登录可读，不加 `@Roles`**——通知是个人收件箱，admin 与 user 一视同仁
 * （未登录由全局 SessionsGuard 拦成 401）。
 *
 * 路径顺序说明：`read-all` 与 `:id/read` 不会互相吞——前者的第二段是常量 `read-all` 且没有第三段，
 * 后者的第二段带 `ParseIntPipe`（`read-all` 传进去会 400 而不是静默命中）。两条路由形状不同，
 * 与 vue-router 那类「通配吃路径」的失败模式无关。
 */
@Controller('notifications')
export class NotificationsCenterController {
  constructor(private readonly notes: NotificationsService) {}

  @Get()
  list(@Req() req: Request, @Query() q: ListNotificationsQueryDto): Promise<NotificationPage> {
    return this.notes.list(this.userId(req), {
      // 查询串是**字符串**且 ParseIntPipe 不作用于 `@Query()` 对象属性，钳位必须在服务层做
      // （`clampPage`/`clampPageSize` 已按「非法 → 默认、超限 → 上限」处理，故这里直接透传原始值）
      page: q?.page as unknown as number,
      pageSize: q?.pageSize as unknown as number,
      // 只认字符串 'true'：'1'/'yes'/空串都按「不过滤」处理（省略与 false 必须同义）
      unreadOnly: q?.unreadOnly === 'true',
    });
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  async markRead(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.notes.markRead(this.userId(req), id);
  }

  /**
   * 重发评审报告邮件（notification-resend-email）：**仅 admin**，且只能重发自己的通知行。
   * 202 = 已入队；投递结果由 worker 写审计，成功时回写该行正文。
   */
  @Post(':id/resend')
  @Roles('admin')
  @HttpCode(HttpStatus.ACCEPTED)
  async resend(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<{ queued: true }> {
    await this.notes.resend(this.userId(req), id);
    return { queued: true };
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK) // 显式声明：Nest 对 POST 默认 201，而这是「改状态」不是「建资源」
  async markAllRead(@Req() req: Request): Promise<{ updated: number }> {
    return { updated: await this.notes.markAllRead(this.userId(req)) };
  }

  private userId(req: Request): number {
    return req.session.userId as number; // 全局 SessionsGuard 已保证存在
  }
}
