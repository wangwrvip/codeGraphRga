import { describe, expect, it } from 'vitest';

import { CHANNEL_KINDS } from '../../constants';
import { createCredentialCipher } from '../../crypto/credential-crypto';
import type { ChannelRow } from './index';
import { createChannels, verifyChannelConfig } from './index';

const KEY = Buffer.alloc(32, 7).toString('base64');
const cipher = createCredentialCipher(KEY);

function row(kind: string, config: unknown, enabled = true): ChannelRow {
  const t = cipher.encrypt(JSON.stringify(config));
  return {
    id: 1, projectId: 1, kind, configEnc: t.enc, configIv: t.iv, configTag: t.tag,
    maskedHint: '', enabled, createdAt: new Date(), updatedAt: new Date(),
  } as ChannelRow;
}

describe('渠道工厂：kid → NotifierChannel', () => {
  it('三条启用且配置合法的行 → 三个渠道都装配出来，且各自 kind 正确', () => {
    const map = createChannels(cipher, [
      row('wecom', { corpid: 'c', corpsecret: 's', agentid: '1' }),
      row('dingtalk', { webhook: 'https://oapi.dingtalk.com/robot/send?access_token=x' }),
      row('email', { host: 'h', port: 25, user: 'u', pass: 'p', from: 'f@a.com' }),
    ]);
    expect([...map.keys()].sort()).toEqual(['dingtalk', 'email', 'wecom']);
    expect(map.get('wecom')?.kind).toBe('wecom');
  });

  it('enabled=false 的行被跳过（不可用不等于报错）', () => {
    const map = createChannels(cipher, [
      row('wecom', { corpid: 'c', corpsecret: 's', agentid: '1' }, false),
      row('dingtalk', { webhook: 'https://oapi.dingtalk.com/robot/send?token=x' }),
    ]);
    expect(map.has('wecom')).toBe(false);
    expect(map.has('dingtalk')).toBe(true);
  });

  it('cipher 为 null（未配主密钥）→ 返回空 Map，不抛给调用方', () => {
    const map = createChannels(null, [row('wecom', { corpid: 'c', corpsecret: 's', agentid: '1' })]);
    expect(map.size).toBe(0);
  });

  it('密文被篡改（解密失败）→ 该渠道不可用，其余渠道照常装配，不抛给调用方', () => {
    const broken = row('wecom', { corpid: 'c', corpsecret: 's', agentid: '1' });
    broken.configEnc = Buffer.from('tampered').toString('base64');
    const map = createChannels(cipher, [broken, row('dingtalk', { webhook: 'https://x/y?token=z' })]);
    expect(map.has('wecom')).toBe(false);
    expect(map.has('dingtalk')).toBe(true);
  });

  it('配置不合法（verifyConfig 非 null）→ 该渠道不可用', () => {
    const map = createChannels(cipher, [row('wecom', { corpid: '', corpsecret: '', agentid: '' })]);
    expect(map.has('wecom')).toBe(false);
  });

  it('未知 kind 的行被忽略（扩展点：新增实现 + 注册表加一项即可，核心不动）', () => {
    const map = createChannels(cipher, [row('webhook', { url: 'https://x' })]);
    expect(map.size).toBe(0);
  });
});

/**
 * 注册表覆盖（T8 修复轮 判断 3）：漏在 CHANNEL_KINDS / maskChannelConfig / api 的 buildChannel
 * 都会被别处的测试或 400 暴露；**唯独漏在 shared 的 BUILDERS 是静默 continue**——没有错误、
 * 没有日志、没有审计，表现为「该渠道永远不投递、只落站内信」。故这里逐 kind 钉住注册表。
 */
const VALID_CONFIG: Record<string, Record<string, unknown>> = {
  wecom: { corpid: 'c', corpsecret: 's', agentid: '1' },
  dingtalk: { webhook: 'https://oapi.dingtalk.com/robot/send?access_token=x' },
  email: { host: 'h', port: 25, user: 'u', pass: 'p', from: 'f@a.com' },
};

describe('渠道注册表覆盖：每个 CHANNEL_KINDS 都必须有实现且能装配', () => {
  it('CHANNEL_KINDS 每一项都能被 createChannels 装配出来（漏注册即静默不投递）', () => {
    const map = createChannels(cipher, CHANNEL_KINDS.map((kind) => row(kind, VALID_CONFIG[kind])));
    expect([...map.keys()].sort()).toEqual([...CHANNEL_KINDS].sort());
    for (const kind of CHANNEL_KINDS) expect(map.get(kind)?.kind).toBe(kind);
  });

  it('verifyChannelConfig：每个 kind 的合法配置都返回 null（与装配共用同一份注册表，不会漂移）', () => {
    for (const kind of CHANNEL_KINDS) {
      expect(verifyChannelConfig(kind, VALID_CONFIG[kind])).toBeNull();
    }
  });

  it('verifyChannelConfig：未注册的 kind 与不合法配置都返回中文原因，不抛错', () => {
    expect(verifyChannelConfig('webhook', { url: 'https://x' })).toContain('webhook');
    expect(verifyChannelConfig('wecom', { corpid: '', corpsecret: '' })).toBe('缺少 corpid');
    expect(verifyChannelConfig('email', {})).toBe('缺少 host');
  });
});
