import {
  Body, Controller, Delete, Get, HttpCode, HttpStatus, NotFoundException, Param, ParseIntPipe, Post, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { PatRowView } from '@kb/kb-core';
import { CreatePatDto } from './dto';
import { TokensService, type PatCreatedView } from './tokens.service';

/**
 * /me/tokens 自服务端点（T5）：登录可读、**无 @Roles**——PAT 是个人凭据，admin 与 user 一视同仁
 * （未登录 401 由全局 SessionsGuard 兜）。越权防线（本文件是唯一入口）：userId **只**取
 * `req.session.userId`，请求里不存在「操作他人令牌」的表达能力。
 *
 * 明文 token 只在 POST 201 响应里回显一次；GET 列表只有安全字段（prefix 供展示），绝无 hash/明文；
 * DELETE 非本人/不存在/已吊销一律 404，不区分原因（不泄露令牌存在性）。
 */
@Controller('me/tokens')
export class TokensController {
  constructor(private readonly tokens: TokensService) {}

  @Get()
  list(@Req() req: Request): Promise<PatRowView[]> {
    return this.tokens.list(this.userId(req));
  }

  /** Nest 对 POST 默认即 201（建资源语义），无需显式 @HttpCode */
  @Post()
  create(@Req() req: Request, @Body() dto: CreatePatDto): Promise<PatCreatedView> {
    return this.tokens.create(this.userId(req), dto.name);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(@Req() req: Request, @Param('id', ParseIntPipe) id: number): Promise<void> {
    if (!(await this.tokens.revoke(this.userId(req), id))) throw new NotFoundException('Not Found');
  }

  private userId(req: Request): number {
    return req.session.userId as number; // 全局 SessionsGuard 已保证存在
  }
}
