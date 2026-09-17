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

import { SvnClient } from './client';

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
      '--non-interactive', '--trust-server-cert-failures', 'unknown-ca']);
  });

  it('凭据 update：追加 --username/--password', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, 'At revision 4160.', ''));
    await new SvnClient().update('/tmp/wc', { username: 'u', password: 'p' });
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args.slice(-7)).toEqual(['--username', 'u', '--password', 'p',
      '--non-interactive', '--trust-server-cert-failures', 'unknown-ca']);
  });

  it('证书：写临时 PEM 并加 --config-option ssl-trust-file，命令后删除', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '', ''));
    const { writeFile, rm } = await import('node:fs/promises');
    await new SvnClient().info('https://svn.example/repo', { certPem: '-----BEGIN CERTIFICATE-----X' });
    expect(writeFile).toHaveBeenCalledWith('/tmp/kb-test-cert/server-ca.pem', expect.any(String));
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toContain('--config-option');
    expect(args.find((a) => String(a).startsWith('servers:global:ssl-trust-file='))).toBe(
      'servers:global:ssl-trust-file=/tmp/kb-test-cert/server-ca.pem');
    expect(rm).toHaveBeenCalledWith('/tmp/kb-test-cert', { recursive: true, force: true });   // M-4：连临时目录一起删
  });

  it('非零退出 → 抛 SvnError 且带分类', async () => {
    spawnMock.mockImplementation(() => fakeProcess(1, '', 'svn: E170001: Authentication error'));
    await expect(new SvnClient().update('/tmp/wc')).rejects.toMatchObject({ kind: 'auth' });
  });

  it('log 命令带 --xml -v 与 -r fromRev:HEAD', async () => {
    spawnMock.mockImplementation(() => fakeProcess(0, '<?xml version="1.0"?><log></log>', ''));
    await new SvnClient().log('https://svn.example/repo', { fromRev: 4161 });
    const args = spawnMock.mock.calls[0][1] as string[];
    expect(args).toEqual(['log', 'https://svn.example/repo', '--xml', '-v', '-r', '4161:HEAD',
      '--non-interactive', '--trust-server-cert-failures', 'unknown-ca']);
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
});
