import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put } from '@nestjs/common';
import { CHANNEL_KINDS, type ChannelConfigView, type ChannelKind } from '@kb/shared';
import { Roles } from '../auth/roles.decorator';
import { ChannelsService } from './channels.service';
import { ChannelTestRunner } from './channel-test.runner';

/** PUT body：config 为明文对象，enabled 省略时保持原值 */
interface UpsertChannelDto { config?: Record<string, unknown>; enabled?: boolean }
/** 测试发送 body */
interface TestChannelDto { address?: string }

/**
 * 项目级通知渠道配置。挂 `admin/projects`，全类 `@Roles('admin')`——
 * 凭据的写读面只对管理员开放（未登录 401 由全局 SessionsGuard 兜）。
 *
 * 响应形状恒为 ChannelConfigView：**不含** config_enc/iv/tag 与明文，仅掩码与是否配置。
 */
@Controller('admin/projects')
@Roles('admin')
export class ChannelsController {
  constructor(
    private readonly channels: ChannelsService,
    private readonly tester: ChannelTestRunner,
  ) {}

  @Get(':id/channels')
  list(@Param('id', ParseIntPipe) id: number): Promise<ChannelConfigView[]> {
    return this.channels.list(id);
  }

  @Put(':id/channels/:kind')
  upsert(
    @Param('id', ParseIntPipe) id: number,
    @Param('kind') kind: string,
    @Body() dto: UpsertChannelDto,
  ): Promise<ChannelConfigView> {
    const k = this.parseKind(kind);
    if (!dto?.config || typeof dto.config !== 'object') throw new BadRequestException('缺少 config');
    return this.channels.upsert(id, k, dto.config, dto.enabled);
  }

  @Delete(':id/channels/:kind')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseIntPipe) id: number, @Param('kind') kind: string): Promise<void> {
    await this.channels.remove(id, this.parseKind(kind));
  }

  /**
   * 测试发送：先轻校验配置（verifyConfig），再真发一条测试消息。
   * 失败不抛 5xx，而是以 `{ ok:false, error }` 返回——管理端要展示失败原因。
   */
  @Post(':id/channels/:kind/test')
  @HttpCode(HttpStatus.OK)
  async test(
    @Param('id', ParseIntPipe) id: number,
    @Param('kind') kind: string,
    @Body() dto: TestChannelDto,
  ): Promise<{ ok: boolean; error?: string }> {
    const k = this.parseKind(kind);
    const address = typeof dto?.address === 'string' ? dto.address.trim() : '';
    if (!address) return { ok: false, error: '缺少接收地址' };
    return this.tester.run(id, k, address);
  }

  private parseKind(kind: string): ChannelKind {
    if (!(CHANNEL_KINDS as readonly string[]).includes(kind)) {
      throw new BadRequestException(`未知的通知渠道：${kind}`);
    }
    return kind as ChannelKind;
  }
}
