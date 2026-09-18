import { describe, expect, it } from 'vitest';
import { CHANNEL_KINDS, type ChannelKind } from './constants';
import { maskChannelConfig } from './notify';
import type { ChannelTarget, NotifierChannel, RenderedMessage } from './notify';

describe('maskChannelConfig：明文配置 → 展示用掩码（不泄露 secret）', () => {
  it('wecom：corpid/agentid 各留前 3 位，corpsecret 完全不出现在输出里', () => {
    const masked = maskChannelConfig('wecom', {
      corpid: 'ww1234567890',
      corpsecret: 'SECRET_VALUE_XYZ',
      agentid: '100001',
    });
    expect(masked).toBe('corpid=ww1***, agentid=100***');
    expect(masked).not.toContain('SECRET_VALUE_XYZ');
  });

  it('wecom：agentid 为数字时先转字符串再掩码（与落库归一一致）', () => {
    expect(maskChannelConfig('wecom', { corpid: 'ww1234567890', corpsecret: 'S', agentid: 100001 }))
      .toBe('corpid=ww1***, agentid=100***');
  });

  it('dingtalk：webhook 的 access_token 只露前后各 3 位，secret 不出现', () => {
    const masked = maskChannelConfig('dingtalk', {
      webhook: 'https://oapi.dingtalk.com/robot/send?access_token=abc123def456',
      secret: 'DING_SECRET_ABC',
    });
    expect(masked).toBe('webhook=...access_token=abc***456');
    expect(masked).not.toContain('DING_SECRET_ABC');
    // 掩码后不得留下可直接使用的完整 token
    expect(masked).not.toContain('abc123def456');
  });

  it('dingtalk：token 过短时不露原值，整体打码', () => {
    const masked = maskChannelConfig('dingtalk', { webhook: 'https://oapi.dingtalk.com/robot/send?access_token=ab' });
    expect(masked).not.toContain('access_token=ab');
    expect(masked).toContain('***');
  });

  it('email：user 留前 1 位，host:port 原样展示，pass 不出现', () => {
    const masked = maskChannelConfig('email', {
      host: 'smtp.a.com', port: 465, secure: true, user: 'kb@a.com', pass: 'PASS_VALUE', from: 'kb@a.com',
    });
    expect(masked).toBe('user=k***, host=smtp.a.com:465');
    expect(masked).not.toContain('PASS_VALUE');
  });

  it('字段缺失或类型异常时不抛错，也不泄露任何传入值', () => {
    expect(maskChannelConfig('wecom', {})).toBe('corpid=, agentid=');
    expect(maskChannelConfig('dingtalk', { webhook: 42 })).toBe('webhook=');
    expect(maskChannelConfig('email', { host: null, port: null })).toBe('user=, host=:');
  });
});

describe('NotifierChannel 契约：类型形状可被外部实现满足', () => {
  const fake = (verifyError: string | null): NotifierChannel & { sent: Array<[ChannelTarget, RenderedMessage]> } => {
    const sent: Array<[ChannelTarget, RenderedMessage]> = [];
    return {
      kind: 'wecom',
      sent,
      verifyConfig: () => verifyError,
      async send(target, msg) { sent.push([target, msg]); },
    };
  };

  it('verifyConfig 返回中文原因即视为「不可用」；返回 null 即可用', () => {
    expect(fake('缺少 corpid')).toBeDefined();
    expect(fake('缺少 corpid').verifyConfig()).toBe('缺少 corpid');
    expect(fake(null).verifyConfig()).toBeNull();
  });

  it('send 收到渠道无关的收件人标识与渲染结果', async () => {
    const ch = fake(null);
    const msg: RenderedMessage = { title: '标题', markdown: '正文', url: 'https://kb/x', level: 'alert' };
    await ch.send({ address: 'userid-1' }, msg);
    expect(ch.sent).toEqual([[{ address: 'userid-1' }, msg]]);
  });

  it('send 失败必须抛错（由上层记审计并降级站内信），不得静默吞掉', async () => {
    const ch: NotifierChannel = {
      kind: 'email',
      verifyConfig: () => null,
      send: async () => { throw new Error('smtp 550'); },
    };
    await expect(ch.send({ address: 'a@b.com' }, { title: 't', markdown: 'm', level: 'info' })).rejects.toThrow('smtp 550');
  });

  it('CHANNEL_KINDS 恰好是三类渠道，且每类都有掩码实现（漏一个即 throw）', () => {
    expect(CHANNEL_KINDS).toEqual(['wecom', 'dingtalk', 'email']);
    for (const kind of CHANNEL_KINDS) {
      expect(() => maskChannelConfig(kind as ChannelKind, {})).not.toThrow();
    }
  });
});
