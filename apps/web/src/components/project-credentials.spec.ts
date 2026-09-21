import { describe, expect, it } from 'vitest';
import { buildCredentialsPayload, emptyCredentialForm } from './project-credentials';

describe('buildCredentialsPayload：建项目凭据 payload 组装（svn-mtls-cred）', () => {
  it('全空 → undefined（匿名只读，不带 credentials 键）', () => {
    expect(buildCredentialsPayload(emptyCredentialForm())).toBeUndefined();
  });

  it('mTLS 三件套 + Basic 全给 → 5 字段齐带', () => {
    expect(buildCredentialsPayload({
      username: 'test-user', password: 'test-pass', caPem: '-----BEGIN CERTIFICATE-----x',
      clientCertP12Base64: Buffer.from('p12').toString('base64'), clientCertPassword: 'test-cert-pass',
    })).toEqual({
      username: 'test-user', password: 'test-pass', caPem: '-----BEGIN CERTIFICATE-----x',
      clientCertP12Base64: Buffer.from('p12').toString('base64'), clientCertPassword: 'test-cert-pass',
    });
  });

  it('只选 p12 不填密码 → 带 p12 不带 clientCertPassword（空密码是合法 p12）', () => {
    const p = buildCredentialsPayload({ ...emptyCredentialForm(), clientCertP12Base64: 'cDEy' });
    expect(p).toEqual({ clientCertP12Base64: 'cDEy' });
  });

  it('只填证书密码没选 p12 → 整体视为匿名（undefined；服务端会丢弃该字段，不发免生「已配 mTLS」错觉）', () => {
    expect(buildCredentialsPayload({ ...emptyCredentialForm(), clientCertPassword: 'test-cert-pass' })).toBeUndefined();
  });
});
