import { describe, expect, it } from 'vitest';
import { createCredentialCipher, masterKeyDecision } from './credential-crypto';

const KEY32 = Buffer.alloc(32, 7).toString('base64');

describe('createCredentialCipher', () => {
  it('加解密往返还原明文', () => {
    const c = createCredentialCipher(KEY32);
    const triple = c.encrypt(JSON.stringify({ username: 'svnuser', password: 'p@ss/中文' }));
    expect(triple.enc).not.toContain('svnuser');
    expect(c.decrypt(triple)).toBe(JSON.stringify({ username: 'svnuser', password: 'p@ss/中文' }));
  });
  it('两次加密同一明文产生不同密文（随机 IV）', () => {
    const c = createCredentialCipher(KEY32);
    expect(c.encrypt('x').enc).not.toBe(c.encrypt('x').enc);
  });
  it('篡改 tag 后解密抛错（GCM 认证失败）', () => {
    const c = createCredentialCipher(KEY32);
    const t = c.encrypt('secret');
    const bad = { ...t, tag: Buffer.alloc(16, 1).toString('base64') };
    expect(() => c.decrypt(bad)).toThrow();
  });
  it('用错误密钥解密抛错', () => {
    const t = createCredentialCipher(KEY32).encrypt('secret');
    expect(() => createCredentialCipher(Buffer.alloc(32, 9).toString('base64')).decrypt(t)).toThrow();
  });
  it('密钥非 32 字节时创建即抛错并给出指引', () => {
    expect(() => createCredentialCipher(Buffer.alloc(16).toString('base64'))).toThrow(/KB_MASTER_KEY/);
  });
});

describe('masterKeyDecision 决策矩阵', () => {
  it('有效密钥 → ok', () => expect(masterKeyDecision(KEY32, true)).toBe('ok'));
  it('缺失密钥但有密文 → refuse（拒启）', () => expect(masterKeyDecision(undefined, true)).toBe('refuse'));
  it('缺失密钥且无密文 → ok-no-ciphertext', () => expect(masterKeyDecision(undefined, false)).toBe('ok-no-ciphertext'));
  it('密钥长度错误且有密文 → refuse', () => expect(masterKeyDecision('aGk=', true)).toBe('refuse'));
});
