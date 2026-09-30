import { Injectable, Logger } from '@nestjs/common';
import {
  ChannelSendError,
  DingtalkChannel,
  EmailChannel,
  WecomChannel,
  type ChannelKind,
  type ChannelTarget,
  type FetchLike,
  type NotifierChannel,
  type RenderedMessage,
  type SmtpSocket,
  type SmtpSocketOptions,
} from '@kb/shared';
import { ChannelsService } from './channels.service';

/** 测试发送的固定消息（渠道无关） */
export function testMessage(): RenderedMessage {
  return {
    title: '知识库通知渠道测试',
    markdown: '这是一条来自知识库平台的通知渠道测试消息，收到即表示配置可用。',
    level: 'info',
  };
}

/**
 * 按渠道 kind 构造实现。与 worker 的注册表同源——两边都从 @kb/shared 取**同一份实现**，
 * 不存在两份 verifyConfig 漂移（T8 裁决：渠道实现落 shared 的动因之一）。
 *
 * 扩展点：新增渠道 = 在这里加一个 case + 在 shared 的 CHANNEL_KINDS 加一项；
 * 通知编排层与本模块其余部分不受影响。
 *
 * deps.transport 让集成测试注入假传输层（不打真实企微/钉钉/SMTP）；
 * 生产缺省用真实网络。
 */
export function buildChannel(
  kind: ChannelKind,
  config: Record<string, unknown>,
  deps: ChannelBuildDeps = {},
): NotifierChannel {
  switch (kind) {
    case 'wecom':
      return new WecomChannel(config, deps.fetchImpl ?? (globalThis.fetch as never));
    case 'dingtalk':
      return new DingtalkChannel(config, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {});
    case 'email':
      return new EmailChannel(config, deps.socketFactory ? { socketFactory: deps.socketFactory } : {});
    default:
      throw new Error(`未知的通知渠道：${String(kind)}`);
  }
}

/** 传输层注入：仅测试使用（单测/集成不得打真实外网） */
export interface ChannelBuildDeps {
  fetchImpl?: FetchLike;
  socketFactory?: (opts: SmtpSocketOptions) => SmtpSocket;
}

/**
 * 「测试发送」编排：verifyConfig 轻校验 → **真发一条**。
 *
 * 失败一律收敛成 `{ ok:false, error }`（不抛 5xx）：管理端要的是可读原因。
 *
 * 错误外逃防线（T8 修复轮 I-5）：渠道失败信息里混着**远端可控文本**（SMTP 应答行、
 * 企微/钉钉 errmsg），而本端点的 error 会直接回给前端。故：
 * - 只透出 `ChannelSendError` 的 message——它的文案由共享的渠道实现固定构造，只含响应码/errcode；
 * - **其余任何异常一律折叠成通用文案**，绝不直传底层 message（将来新增的渠道实现、
 *   第三方实现、以及 SMTP 回显 AUTH 行的恶意服务器都被这一条兜住）。
 */
@Injectable()
export class ChannelTestRunner {
  private readonly logger = new Logger(ChannelTestRunner.name);
  private deps: ChannelBuildDeps = {};

  constructor(private readonly channels: ChannelsService) {}

  /** 测试用：注入假传输层，避免集成用例打真实外网 */
  withDeps(deps: ChannelBuildDeps): this {
    this.deps = deps;
    return this;
  }

  async run(projectId: number, kind: ChannelKind, address: string): Promise<{ ok: boolean; error?: string }> {
    const config = await this.channels.getPlainConfig(projectId, kind);
    if (!config) return { ok: false, error: '未配置该渠道' };

    const channel = buildChannel(kind, config, this.deps);
    const invalid = channel.verifyConfig();
    if (invalid !== null) return { ok: false, error: invalid };

    const target: ChannelTarget = { address };
    try {
      await channel.send(target, testMessage());
      this.logger.log(`渠道测试发送成功：projectId=${projectId} kind=${kind}`);
      return { ok: true };
    } catch (e) {
      const safe = e instanceof ChannelSendError ? e.message : '渠道发送失败，请查看服务端日志';
      // 日志只记安全文案：远端文本一律不进 warn（凭据可能被远端回显在里面）
      this.logger.warn(`渠道测试发送失败：kind=${kind} error=${safe}`);
      return { ok: false, error: safe };
    }
  }
}
