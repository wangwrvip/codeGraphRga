import { describe, expect, it } from 'vitest';

import { createCredentialCipher } from '../../crypto/credential-crypto';
import type { ChannelRow } from './index';
import { createChannels } from './index';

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
