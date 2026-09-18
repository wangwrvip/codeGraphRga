import { Body, Controller, HttpCode, HttpStatus, HttpException, Inject, Param, ParseIntPipe, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { DataSource } from 'typeorm';
import type { ReviewEntity } from '@kb/db';
import type { UserRole } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { ReviewsService } from './reviews.service';
import { TransitionReviewDto } from './types';

/**
 * 评审的写入口（**登录可读，不加 `@Roles`**）：谁能流转由 ReviewsService 按
 * 「指派人 or admin」逐笔判定——同一路由对不同评审的答案不同，不是「整类接口的准入」，
 * 所以不能用 RolesGuard 表达（未登录仍是全局 SessionsGuard 拦下的 401）。
 *
 * 越权面收口：actor 的 id 只取自 `req.session.userId`，角色由该 id 查 `users` 表得到。
 * 请求体里没有 role/userId 的读处——接口上不存在「以他人的管理员身份流转」的表达能力。
 */
@Controller('reviews')
export class ReviewsController {
  constructor(
    private readonly reviews: ReviewsService,
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
  ) {}

  @Post(':id/transition')
  @HttpCode(HttpStatus.OK)
  async transition(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TransitionReviewDto,
  ): Promise<ReviewEntity> {
    const actorId = req.session.userId as number;   // 全局 SessionsGuard 已保证存在
    return this.reviews.transition(id, actorId, await this.actorRoleOf(actorId), dto.to, dto.comment);
  }

  /** 角色只从 session 用户查库得来（与 RolesGuard 同源的口径），请求体里的 role 一律不读 */
  private async actorRoleOf(userId: number): Promise<UserRole> {
    const rows = (await this.ds.query('SELECT role FROM users WHERE id=$1', [userId])) as Array<{ role: UserRole }>;
    const role = rows[0]?.role;
    // session 指向一个已不存在的用户（被删号）：当作未登录，而不是降级成普通用户继续走
    if (!role) throw new HttpException('登录用户不存在', HttpStatus.UNAUTHORIZED);
    return role;
  }
}
