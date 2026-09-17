import { describe, expect, it } from 'vitest';
import { createCredentialCipher } from '@kb/shared';
import { CredentialUnavailableError, decryptProjectAuth } from './project-auth';
import type { ProjectRow } from '../common/project-row';

function row(partial: Partial<ProjectRow>): ProjectRow {
  return { id: 1, slug: 'x', name: 'x', svn_url: 'https://svn.example/x', product_slug: 'p', status: 'ready',
    index_status: 'ready', cred_enc: null, cred_iv: null, cred_tag: null, has_cert: false,
    cert_enc: null, cert_iv: null, cert_tag: null, ...partial };
}

describe('decryptProjectAuth：api 侧凭据解密（与 worker resolveAuth 同语义）', () => {
  it('匿名项目 → undefined', () => {
    expect(decryptProjectAuth({ masterKey: 'k' } as never, row({}))).toBeUndefined();
  });

  it('有密文 + 主密钥可用 → 解出 SvnAuth（含证书）', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const cipher = createCredentialCipher(key);
    const blob = cipher.encrypt(JSON.stringify({ username: 'svnuser', password: 'pw' }));
    const cert = cipher.encrypt('-----BEGIN CERTIFICATE-----x');
    const auth = decryptProjectAuth({ masterKey: key } as never, row({
      cred_enc: blob.enc, cred_iv: blob.iv, cred_tag: blob.tag, has_cert: true,
      cert_enc: cert.enc, cert_iv: cert.iv, cert_tag: cert.tag,
    }));
    expect(auth).toEqual({ username: 'svnuser', password: 'pw', certPem: '-----BEGIN CERTIFICATE-----x' });
  });

  it('有密文 + 主密钥缺失 → CredentialUnavailableError（上层降级/503）', () => {
    const key = Buffer.alloc(32, 9).toString('base64');
    const cipher = createCredentialCipher(key);
    const blob = cipher.encrypt('{"username":"u","password":"p"}');
    expect(() => decryptProjectAuth({ masterKey: undefined } as never, row({ cred_enc: blob.enc, cred_iv: blob.iv, cred_tag: blob.tag })))
      .toThrow(CredentialUnavailableError);
  });
});
