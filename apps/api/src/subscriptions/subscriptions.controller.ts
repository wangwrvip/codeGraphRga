import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { SessionUser } from '../auth/sessions.guard';
import { SubscriptionsService, type PrefView, type SubscriptionView } from './subscriptions.service';

/** POST /subscriptions 的 body。`userId` 即便传了也不读（见控制器注释） */
interface AddSubscriptionDto {
  projectId?: number;
  pathPattern?: string;
}
/** PUT /me/notify-prefs/:kind 的 body */
interface PutPrefDto {
  address?: unknown;
}

/**
 * 订阅（design §3.3）：**登录可读，不加 `@Roles`**——订阅是个人设置，admin 与 user 一视同仁
 * （未登录由全局 SessionsGuard 拦成 401）。
 *
 * 越权防线（本文件是唯一入口）：用户 id **只**取自 `req.session.userId`。请求体/查询串里的
 * `userId` 一律不读——接口上根本不存在「以他人身份写订阅」的表达能力，而不是靠校验拦住它。
 */
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private readonly subs: SubscriptionsService) {}

  @Get()
  list(@Req() req: Request): Promise<SubscriptionView[]> {
    return this.subs.listMine(this.userId(req), req.user as SessionUser);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  add(@Req() req: Request, @Body() dto: AddSubscriptionDto): Promise<{ id: number }> {
    // dto.userId 刻意不读：写入的永远是 session 用户
    return this.subs.add(this.userId(req), dto?.projectId as number, dto?.pathPattern, req.user as SessionUser);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<void> {
    await this.subs.remove(this.userId(req), id);
  }

  private userId(req: Request): number {
    return req.session.userId as number; // 全局 SessionsGuard 已保证存在
  }
}

/**
 * 我的通知偏好（`user_notify_prefs`）：每个渠道一条收件地址。
 *
 * 回显纪律：只回 `{ kind, address, maskedAddress }`——address 是用户自己填的投递标识，
 * 不是凭据；凭据（渠道 corpsecret / smtp pass 等）只存在于 `notification_channels`，
 * 由 ChannelsController 的掩码视图负责，与本接口没有任何交集。
 */
@Controller('me/notify-prefs')
export class NotifyPrefsController {
  constructor(private readonly subs: SubscriptionsService) {}

  @Get()
  list(@Req() req: Request): Promise<PrefView[]> {
    return this.subs.listPrefs(this.userId(req));
  }

  @Put(':kind')
  put(@Req() req: Request, @Param('kind') kind: string, @Body() dto: PutPrefDto): Promise<{ kind: string; maskedAddress: string }> {
    return this.subs.putPref(this.userId(req), kind, dto?.address);
  }

  @Delete(':kind')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Req() req: Request, @Param('kind') kind: string): Promise<void> {
    await this.subs.removePref(this.userId(req), kind);
  }

  private userId(req: Request): number {
    return req.session.userId as number;
  }
}
