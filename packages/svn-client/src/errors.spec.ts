import { describe, expect, it } from 'vitest';
import { classifySvnError } from './errors';

describe('svn 错误四分类', () => {
  it('证书失败 → cert', () => {
    const e = classifySvnError('svn: E230001: Server certificate verification failed: issuer is not trusted', 1);
    expect(e.kind).toBe('cert');
  });
  it('凭据失败 → auth', () => {
    const e = classifySvnError('svn: E170001: Authentication error from server: Password incorrect', 1);
    expect(e.kind).toBe('auth');
  });
  it('网络不可达 → network', () => {
    const e = classifySvnError('svn: E170013: Unable to connect to a repository at URL', 1);
    expect(e.kind).toBe('network');
  });
  it('其余 → other', () => {
    expect(classifySvnError('svn: E200009: Failed to add file', 1).kind).toBe('other');
  });
  it('cert 关键词优先于 network 关键词', () => {
    const e = classifySvnError('svn: E175002: certificate verification failed while connecting', 1);
    expect(e.kind).toBe('cert');
  });
});
