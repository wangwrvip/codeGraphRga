import { describe, expect, it } from 'vitest';
import { buildCredentialsPayload, buildCredentialsUpdatePayload, emptyCredentialForm } from './project-credentials';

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

describe('buildCredentialsUpdatePayload：既有项目换凭据（合并语义，年度轮换）', () => {
  it('全空 → null：PATCH 会退化成不带 credentials 键的空操作（用户以为换了实际没换），按钮须禁用——null 不是清除语义', () => {
    expect(buildCredentialsUpdatePayload(emptyCredentialForm())).toBeNull();
  });

  it('只填新密码 → 只带 password（合并：留空字段保持库内现值，用户名/证书不掉）', () => {
    expect(buildCredentialsUpdatePayload({ ...emptyCredentialForm(), password: 'new-pw' })).toEqual({ password: 'new-pw' });
  });

  it('只填证书密码、不选新 p12 → 照带 clientCertPassword（与创建不同：库内已有 p12，只换密码是合法轮换）', () => {
    expect(buildCredentialsUpdatePayload({ ...emptyCredentialForm(), clientCertPassword: 'new-cert-pass' }))
      .toEqual({ clientCertPassword: 'new-cert-pass' });
  });

  it('五字段全给 → 齐带（整包替换式合并）', () => {
    expect(buildCredentialsUpdatePayload({
      username: 'u2', password: 'p2', caPem: '-----BEGIN CERTIFICATE-----y',
      clientCertP12Base64: 'cDEy', clientCertPassword: 'cp2',
    })).toEqual({
      username: 'u2', password: 'p2', caPem: '-----BEGIN CERTIFICATE-----y',
      clientCertP12Base64: 'cDEy', clientCertPassword: 'cp2',
    });
  });
});
