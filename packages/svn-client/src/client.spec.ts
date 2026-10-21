import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';

const spawnMock = vi.fn();
vi.mock('node:child_process', () => ({ spawn: (...a: unknown[]) => spawnMock(...a) }));
vi.mock('node:fs/promises', () => ({
  mkdtemp: vi.fn(async () => '/tmp/kb-test-cert'),
  writeFile: vi.fn(async () => undefined),
  rm: vi.fn(async () => undefined),
}));

import { BASE_SVN_FLAGS } from './args';
import { SvnClient } from './client';
import { SVN_CHECKOUT_TIMEOUT_MS, SVN_TIMEOUT_MS } from '@kb/shared';

function fakeProcess(code = 0, stdout = '', stderr = ''): ChildProcess {
  const p = new EventEmitter() as ChildProcess;
  (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
  (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
  queueMicrotask(() => {
    (p.stdout as EventEmitter).emit('data', Buffer.from(stdout));
    (p.stderr as EventEmitter).emit('data', Buffer.from(stderr));
    p.emit('close', code);
  });
  return p;
}

describe('SvnClient 命令组装（mock spawn）', () => {
  beforeEach(() => { spawnMock.mockReset(); });
  afterEach(() => { vi.useRealTimers(); });

  it('匿名 checkout：携带统一 flags 与目标目录', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, 'Checked out revision 4160.', ''));
    await new SvnClient().checkout('https://svn.example/repo/trunk', '/tmp/wc');
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toEqual(['checkout', 'https://svn.example/repo/trunk', '/tmp/wc',
      ...BASE_SVN_FLAGS]);
  });

  it('凭据 update：追加 --username/--password', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, 'At revision 4160.', ''));
    await new SvnClient().update('/tmp/wc', { username: 'u', password: 'p' });
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toEqual(['update', '/tmp/wc', '--username', 'u', '--password', 'p',
      ...BASE_SVN_FLAGS]);
  });

  it('CA 信任链：写临时 PEM 并加 --config-option ssl-authority-files，命令后删除', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '', ''));
    const { writeFile, rm } = await import('node:fs/promises');
    await new SvnClient().info('https://svn.example/repo', { caPem: '-----BEGIN CERTIFICATE-----X' });
    expect(writeFile).toHaveBeenCalledWith('/tmp/kb-test-cert/server-ca.pem', expect.any(String));
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toContain('--config-option');
    // 配置项名必须是 ssl-authority-files：此前挂的 ssl-trust-file 并不存在，svn 只警告
    // 「Ignoring unknown value」照常跑——证书信任从未生效（潜伏 bug，mTLS 支持时修正）
    expect(args.find((a) => String(a).startsWith('servers:global:ssl-authority-files='))).toBe(
      'servers:global:ssl-authority-files=/tmp/kb-test-cert/server-ca.pem');
    expect(args.some((a) => String(a).startsWith('servers:global:ssl-trust-file='))).toBe(false);
    expect(rm).toHaveBeenCalledWith('/tmp/kb-test-cert', { recursive: true, force: true });   // M-4：连临时目录一起删
  });

  it('mTLS：caPem + p12 同给 → 三个 config-option（authority/client-cert-file/password），p12 base64 解码落盘', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '', ''));
    const { writeFile } = await import('node:fs/promises');
    await new SvnClient().info('https://svn.example/repo', {
      caPem: '-----BEGIN CERTIFICATE-----X',
      clientCertP12Base64: Buffer.from('fake-p12-bytes').toString('base64'),
      clientCertPassword: 'test-cert-pass',
    });
    // p12 必须按二进制解码后写入（svn 读的是 PKCS#12 文件，不是 base64 文本）
    expect(writeFile).toHaveBeenCalledWith('/tmp/kb-test-cert/client.p12', Buffer.from('fake-p12-bytes'));
    const args = spawnMock.mock.calls[0][1] as string[];
    // 只看证书的三个 config-option（BASE_SVN_FLAGS 自带的 password-stores= 不是本用例的关注点）
    const configValues = args.filter((a, i) => args[i - 1] === '--config-option' && String(a).startsWith('servers:'));
    expect(configValues).toEqual([
      'servers:global:ssl-authority-files=/tmp/kb-test-cert/server-ca.pem',
      'servers:global:ssl-client-cert-file=/tmp/kb-test-cert/client.p12',
      'servers:global:ssl-client-cert-password=test-cert-pass',
    ]);
  });

  it('mTLS 脱敏：命令失败时 SvnError.command 盖住证书密码（凭据绝不进错误消息）', async () => {
    spawnMock.mockImplementation(() => fakeProcess(1, '', 'svn: E230001: cert'));
    const err: { kind?: string; command?: string } = await new SvnClient()
      .info('https://svn.example/repo', {
        clientCertP12Base64: Buffer.from('p12').toString('base64'),
        clientCertPassword: 'test-cert-pass',
      })
      .catch((e: unknown) => e as { kind?: string; command?: string });
    expect(err.kind).toBe('cert');
    // 命令串里证书密码段必须已盖住：形如 servers:global:ssl-client-cert-password=***
    expect(err.command).toContain('servers:global:ssl-client-cert-password=***');
    expect(err.command).not.toContain('test-cert-pass');
  });

  it('非零退出 → 抛 SvnError 且带分类', async () => {
    spawnMock.mockImplementation(() => fakeProcess(1, '', 'svn: E170001: Authentication error'));
    await expect(new SvnClient().update('/tmp/wc')).rejects.toMatchObject({ kind: 'auth' });
  });

  it('cleanup：本地维护命令（带统一 flags，不带凭据）', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '', ''));
    await new SvnClient().cleanup('/tmp/wc');
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toEqual(['cleanup', '/tmp/wc', ...BASE_SVN_FLAGS]);
  });

  it('log 命令带 --xml -v 与 -r fromRev:HEAD', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '<?xml version="1.0"?><log></log>', ''));
    await new SvnClient().log('https://svn.example/repo', { fromRev: 4161 });
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toEqual(['log', 'https://svn.example/repo', '--xml', '-v', '-r', '4161:HEAD',
      ...BASE_SVN_FLAGS]);
  });

  it('diffRaw 返回原始 Buffer（编码判定交由调用方，如 decodeDiffBuffer）', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, 'Index: a.c\n', ''));
    const buf = await new SvnClient().diffRaw('https://svn.example/repo', 4160, 4161);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.toString('utf8')).toBe('Index: a.c\n');
    // argv 与 diff 完全一致
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toEqual(['diff', '-r', '4160:4161', 'https://svn.example/repo', ...BASE_SVN_FLAGS]);
  });

  it('string 路径回归：默认 stdout 仍是解码后的字符串（多字节在整体 concat 后才解码）', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '中文', ''));
    const r = await new SvnClient().update('/tmp/wc');
    expect(typeof r.output).toBe('string');
    expect(r.output).toBe('中文');
  });

  it('超时触发 SIGKILL 并抛 SvnError(other)', async () => {
    vi.useFakeTimers();
    const p = new EventEmitter() as ChildProcess;
    (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
    (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
    (p as unknown as { kill: unknown }).kill = vi.fn();
    spawnMock.mockImplementation(() => p);
    const client = new SvnClient({ timeoutMs: 50 });
    const promise = client.update('/tmp/wc');
    const assertion = expect(promise).rejects.toMatchObject({ kind: 'other', message: /超时/ });
    await vi.advanceTimersByTimeAsync(60);
    await assertion;
  });

  it('checkout 超时独立放宽：常规命令超时上限到点不杀，2 小时上限才 SIGKILL', async () => {
    // 大仓库全量检出跑几十分钟是常态：与 update 共用 600s 上限会在中途 SIGKILL，
    // 工作副本必留残锁（E155037），下一次同步再也起不来——checkout 必须吃独立上限。
    vi.useFakeTimers();
    const p = new EventEmitter() as ChildProcess;
    (p as unknown as { stdout: EventEmitter }).stdout = new EventEmitter();
    (p as unknown as { stderr: EventEmitter }).stderr = new EventEmitter();
    (p as unknown as { kill: unknown }).kill = vi.fn();
    spawnMock.mockImplementation(() => p);
    // 客户端级 50ms 只作用于常规命令（对照上一用例）：若 checkout 没吃独立上限，这里立刻被杀
    const client = new SvnClient({ timeoutMs: 50 });
    let failure: unknown;
    client.checkout('https://svn.example/repo', '/tmp/wc').catch((e: unknown) => { failure = e; });
    await vi.advanceTimersByTimeAsync(SVN_TIMEOUT_MS + 60_000);
    expect(failure).toBeUndefined(); // 常规命令的超时上限（+余量）到点不杀 checkout
    await vi.advanceTimersByTimeAsync(SVN_CHECKOUT_TIMEOUT_MS);
    expect(failure).toMatchObject({ kind: 'other' });
    expect(String((failure as Error).message)).toMatch(/超时/);
  });

  it('info 解析 Repository Root（纯增量）', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0,
      'Path: trunk\nURL: https://svn.example/repo/trunk\nRepository Root: https://svn.example/repo\nRevision: 42\n', ''));
    const r = await new SvnClient().info('https://svn.example/repo/trunk');
    expect(r).toEqual({
      url: 'https://svn.example/repo/trunk',
      revision: 42,
      repositoryRoot: 'https://svn.example/repo',
    });
  });

  it('info 无 Repository Root 行 → repositoryRoot 为 undefined', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0,
      'URL: https://svn.example/repo/trunk\nRevision: 42\n', ''));
    const r = await new SvnClient().info('https://svn.example/repo/trunk');
    expect(r.repositoryRoot).toBeUndefined();
  });
});
