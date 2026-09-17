import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SVN_TIMEOUT_MS } from '@kb/shared';
import { BASE_SVN_FLAGS, buildAuthArgs } from './args';
import { SvnError, classifySvnError } from './errors';
import { parseSvnLogXml } from './log-xml';
import type { SvnAuth, SvnInfoResult, SvnLogEntry, SvnLogOptions } from './types';

export interface SvnClientOptions { binary?: string; timeoutMs?: number }

export class SvnClient {
  constructor(private readonly opts: SvnClientOptions = {}) {}

  async info(url: string, auth?: SvnAuth): Promise<SvnInfoResult> {
    const { stdout } = await this.run(['info', url, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    const line = stdout.split('\n').find((l) => l.startsWith('URL:'));
    const revLine = stdout.split('\n').find((l) => l.startsWith('Revision:'));
    return { url: line?.slice(4).trim() ?? url, revision: Number(revLine?.split(':')[1] ?? 0) };
  }

  async checkout(url: string, dir: string, auth?: SvnAuth): Promise<void> {
    await this.run(['checkout', url, dir, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
  }

  async update(dir: string, auth?: SvnAuth): Promise<{ output: string }> {
    const { stdout } = await this.run(['update', dir, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    return { output: stdout };
  }

  async log(url: string, opts: SvnLogOptions = {}, auth?: SvnAuth): Promise<SvnLogEntry[]> {
    const args = ['log', url, '--xml', '-v'];
    if (opts.fromRev !== undefined) args.push('-r', `${opts.fromRev}:HEAD`);
    if (opts.limit) args.push('--limit', String(opts.limit));
    const { stdout } = await this.run([...args, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    return parseSvnLogXml(stdout);
  }

  async diff(url: string, from: number, to: number, auth?: SvnAuth): Promise<string> {
    const { stdout } = await this.run(['diff', '-r', `${from}:${to}`, url, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    return stdout;
  }

  /** 证书：解密后的 PEM 写临时文件（tmpfs），命令结束后连目录删除——明文不落持久盘（M-4） */
  private async run(args: string[], auth?: SvnAuth): Promise<{ stdout: string; stderr: string }> {
    let certDir: string | null = null;
    const finalArgs = [...args];
    if (auth?.certPem) {
      certDir = await mkdtemp(join(tmpdir(), 'kb-cert-'));
      const certFile = join(certDir, 'server-ca.pem');
      await writeFile(certFile, auth.certPem);
      finalArgs.push('--config-option', `servers:global:ssl-trust-file=${certFile}`);
    }
    try {
      return await this.spawnSvn(finalArgs);
    } finally {
      if (certDir) await rm(certDir, { recursive: true, force: true });
    }
  }

  private spawnSvn(args: string[]): Promise<{ stdout: string; stderr: string }> {
    const timeoutMs = this.opts.timeoutMs ?? SVN_TIMEOUT_MS;
    // I-2：--password 值在命令串中脱敏（宿主 svn 1.9.3 无 --password-from-stdin，argv 传递为既有约束，
    // 但错误对象/日志绝不能再携带明文——此处构造的 cmd 是 SvnError.command 的唯一来源）
    const cmd = `${this.opts.binary ?? 'svn'} ${args
      .map((a, i) => (args[i - 1] === '--password' ? '***' : /[\s"]/.test(a) ? JSON.stringify(a) : a))
      .join(' ')}`;
    return new Promise((resolve, reject) => {
      const child = spawn(this.opts.binary ?? 'svn', args, { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new SvnError('other', `svn 命令超时（>${timeoutMs}ms 已 SIGKILL）`, stderr, cmd));
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (e) => { clearTimeout(timer); reject(new SvnError('other', e.message, stderr, cmd)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return resolve({ stdout, stderr });
        reject(classifySvnError(stderr, code ?? -1, cmd));
      });
    });
  }
}
