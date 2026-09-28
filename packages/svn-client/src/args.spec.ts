import { describe, expect, it } from 'vitest';
import { BASE_SVN_FLAGS, buildAuthArgs } from './args';

describe('svn 命令组装三态', () => {
  it('匿名：仅基础 flags；证书豁免覆盖自签/主机名不匹配/过期/其他四类（=全豁免）', () => {
    expect(buildAuthArgs(undefined)).toEqual([]);
    // compose 全栈实测（fgv100）：容器干净环境无 ~/.subversion 接受缓存，服务器证书
    // 「已过期 + IP 直连访问域名证书 → cn-mismatch」时仅豁免 unknown-ca 会被 E230001 拒绝
    //（宿主能通只是吃了历史交互接受缓存的红利）；两类是内网 IP 直连部署的常态，一并豁免
    // `other` 补弱算法类：fgv100 证书 RSA1024/RSA-MD5，实测 E230001 含 other reason(s)
    //（2026-09-28 服务器容器实测加 other 后通过）
    expect([...BASE_SVN_FLAGS]).toEqual([
      '--non-interactive',
      '--trust-server-cert-failures',
      'unknown-ca,cn-mismatch,expired,other',
      // 密码不落缓存：干净 HOME 下未解锁的 keyring 会让非交互认证 E215000
      '--config-option', 'config:auth:password-stores=',
    ]);
  });
  it('凭据：追加 --username/--password', () => {
    expect(buildAuthArgs({ username: 'u1', password: 'p1' })).toEqual(['--username', 'u1', '--password', 'p1']);
  });
  it('只有密码时只加 --password', () => {
    expect(buildAuthArgs({ password: 'p1' })).toEqual(['--password', 'p1']);
  });
  it('仅证书（Basic 全空）：不加 --username/--password——证书走 --config-option，与 argv 无关', () => {
    expect(buildAuthArgs({ caPem: '-----BEGIN CERTIFICATE-----x', clientCertP12Base64: 'cDEy' })).toEqual([]);
  });
});
