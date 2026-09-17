import { describe, expect, it } from 'vitest';
import { BASE_SVN_FLAGS, buildAuthArgs } from './args';

describe('svn 命令组装三态', () => {
  it('匿名：仅基础 flags', () => {
    expect(buildAuthArgs(undefined)).toEqual([]);
    expect([...BASE_SVN_FLAGS]).toEqual(['--non-interactive', '--trust-server-cert-failures', 'unknown-ca']);
  });
  it('凭据：追加 --username/--password', () => {
    expect(buildAuthArgs({ username: 'u1', password: 'p1' })).toEqual(['--username', 'u1', '--password', 'p1']);
  });
  it('只有密码时只加 --password', () => {
    expect(buildAuthArgs({ password: 'p1' })).toEqual(['--password', 'p1']);
  });
});
