import { describe, expect, it } from 'vitest';
import { createCredentialCipher } from '@kb/shared';
import { CredentialUnavailableError, decryptProjectAuth, parseCredBlob } from './auth-decrypt';
import type { ProjectRow } from './project';

function row(partial: Partial<ProjectRow>): ProjectRow {
  return { id: 1, slug: 'x', name: 'x', svn_url: 'https://svn.example/x', product_slug: 'p', status: 'ready',
    index_status: 'ready', cred_enc: null, cred_iv: null, cred_tag: null, has_cert: false,
    cert_enc: null, cert_iv: null, cert_tag: null, ...partial };
}

describe('decryptProjectAuth：api 侧凭据解密（与 worker resolveAuth 同语义）', () => {
  it('匿名项目 → undefined', () => {
    expect(decryptProjectAuth({ masterKey: 'k' } as never, row({}))).toBeUndefined();
  });

  it('mTLS 全量 blob（5 字段）→ 解出完整 SvnAuth', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const cipher = createCredentialCipher(key);
    const blob = cipher.encrypt(JSON.stringify({
      username: 'test-user', password: 'pw', caPem: '-----BEGIN CERTIFICATE-----ca',
      clientCertP12Base64: Buffer.from('p12').toString('base64'), clientCertPassword: 'test-cert-pass',
    }));
    const auth = decryptProjectAuth({ masterKey: key } as never, row({
      cred_enc: blob.enc, cred_iv: blob.iv, cred_tag: blob.tag,
    }));
    expect(auth).toEqual({
      username: 'test-user', password: 'pw', caPem: '-----BEGIN CERTIFICATE-----ca',
      clientCertP12Base64: Buffer.from('p12').toString('base64'), clientCertPassword: 'test-cert-pass',
    });
  });

  it('兼容：blob 旧字段名 certPem 读作 caPem（改名前的存储形态）', () => {
    const auth = parseCredBlob(JSON.stringify({ username: 'u', password: 'p', certPem: '-----BEGIN CERTIFICATE-----x' }));
    expect(auth.caPem).toBe('-----BEGIN CERTIFICATE-----x');
  });

  it('兼容：证书在独立三元组（mTLS 前的存储形态）→ 解出为 caPem', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const cipher = createCredentialCipher(key);
    const blob = cipher.encrypt(JSON.stringify({ username: 'svnuser', password: 'pw' }));
    const cert = cipher.encrypt('-----BEGIN CERTIFICATE-----x');
    const auth = decryptProjectAuth({ masterKey: key } as never, row({
      cred_enc: blob.enc, cred_iv: blob.iv, cred_tag: blob.tag, has_cert: true,
      cert_enc: cert.enc, cert_iv: cert.iv, cert_tag: cert.tag,
    }));
    expect(auth).toEqual({ username: 'svnuser', password: 'pw', caPem: '-----BEGIN CERTIFICATE-----x' });
  });

  it('blob 内 caPem 优先于独立三元组（新写入一律走 blob，三元组只是旧数据回退）', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const cipher = createCredentialCipher(key);
    const blob = cipher.encrypt(JSON.stringify({ username: 'u', password: 'p', caPem: 'FROM-BLOB' }));
    const cert = cipher.encrypt('FROM-LEGACY-TRIPLE');
    const auth = decryptProjectAuth({ masterKey: key } as never, row({
      cred_enc: blob.enc, cred_iv: blob.iv, cred_tag: blob.tag, has_cert: true,
      cert_enc: cert.enc, cert_iv: cert.iv, cert_tag: cert.tag,
    }));
    expect(auth?.caPem).toBe('FROM-BLOB');
  });

  it('空 username 归一为 undefined（匿名用户名 + 密码的场景不构造空串 argv）', () => {
    const auth = parseCredBlob(JSON.stringify({ username: '', password: 'p' }));
    expect(auth.username).toBeUndefined();
    expect(auth.password).toBe('p');
  });

  it('有密文 + 主密钥缺失 → CredentialUnavailableError（上层降级/503）', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const cipher = createCredentialCipher(key);
    const blob = cipher.encrypt('{"username":"u","password":"p"}');
    expect(() => decryptProjectAuth({ masterKey: undefined } as never, row({ cred_enc: blob.enc, cred_iv: blob.iv, cred_tag: blob.tag })))
      .toThrow(CredentialUnavailableError);
  });
});
