import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SVN_CHECKOUT_TIMEOUT_MS, SVN_TIMEOUT_MS } from '@kb/shared';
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
    const rootLine = stdout.split('\n').find((l) => l.startsWith('Repository Root:'));
    return {
      url: line?.slice(4).trim() ?? url,
      revision: Number(revLine?.split(':')[1] ?? 0),
      repositoryRoot: rootLine?.slice('Repository Root:'.length).trim() || undefined,
    };
  }

  /** checkout 独立吃 2h 上限（SVN_CHECKOUT_TIMEOUT_MS）：大仓库全量检出跑几十分钟是常态，
   *  共用常规命令的 600s 会在中途 SIGKILL、工作副本必留残锁（E155037），首同步再也起不来。 */
  async checkout(url: string, dir: string, auth?: SvnAuth): Promise<void> {
    await this.run(['checkout', url, dir, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth, {
      timeoutMs: SVN_CHECKOUT_TIMEOUT_MS,
    });
  }

  async update(dir: string, auth?: SvnAuth): Promise<{ output: string }> {
    const { stdout } = await this.run(['update', dir, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS], auth);
    return { output: stdout };
  }

  /** 工作副本维护命令：清残锁（E155037/E155004 的自愈手段，products/ 数据区允许的两个
   *  工作副本维护操作之一）。纯本地操作，不带凭据也不触网。 */
  async cleanup(dir: string): Promise<void> {
    await this.run(['cleanup', dir, ...BASE_SVN_FLAGS]);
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

  /** 与 diff 同 argv，但 stdout 保留**原始字节**：svn 无编码协商，diff 输出即文件原字节
   *  （fgv100 源码中文注释是 GBK，按固定 utf-8 解码必坏字）。编码判定见 decodeDiffBuffer。 */
  async diffRaw(url: string, from: number, to: number, auth?: SvnAuth): Promise<Buffer> {
    const { stdout } = await this.run(
      ['diff', '-r', `${from}:${to}`, url, ...buildAuthArgs(auth), ...BASE_SVN_FLAGS],
      auth,
      { binaryStdout: true },
    );
    return stdout;
  }

  /**
   * 证书材料：解密后的 CA PEM / 客户端 p12 写临时目录（tmpfs），命令结束后连目录删除——
   * 明文不落持久盘（M-4）。svn 只接受文件路径，不接受 stdin/内联值，落盘是唯一通道。
   *
   * 配置项名对照（~/.subversion/servers 的 runtime 等价物，均为 servers:global:*）：
   * - `ssl-authority-files`：信任的服务端 CA 链。**修正**：此前挂的是 `ssl-trust-file`——
   *   该配置项并不存在，svn 只打一行「Ignoring unknown value」警告照常运行，证书信任
   *   从未生效（潜伏 bug；fgv100 mTLS 实测时发现，宿主能通全靠 ~/.subversion 的历史接受缓存）；
   * - `ssl-client-cert-file` / `ssl-client-cert-password`：mTLS 客户端证书（PKCS#12）及其密码，
   *   four-faith 内网 SVN 这类「服务器也验客户端」的部署必需。
   */
  private run(args: string[], auth?: SvnAuth, opts?: { timeoutMs?: number }): Promise<{ stdout: string; stderr: string }>;
  private run(
    args: string[],
    auth: SvnAuth | undefined,
    opts: { binaryStdout: true; timeoutMs?: number },
  ): Promise<{ stdout: Buffer; stderr: string }>;
  private async run(
    args: string[],
    auth?: SvnAuth,
    opts?: { binaryStdout?: boolean; timeoutMs?: number },
  ): Promise<{ stdout: string | Buffer; stderr: string }> {
    let certDir: string | null = null;
    const finalArgs = [...args];
    if (auth?.caPem || auth?.clientCertP12Base64) {
      certDir = await mkdtemp(join(tmpdir(), 'kb-cert-'));
      if (auth.caPem) {
        const caFile = join(certDir, 'server-ca.pem');
        await writeFile(caFile, auth.caPem);
        finalArgs.push('--config-option', `servers:global:ssl-authority-files=${caFile}`);
      }
      if (auth.clientCertP12Base64) {
        const p12File = join(certDir, 'client.p12');
        // p12 是二进制容器：base64 解码后写盘，写 base64 文本 svn 读不出来
        await writeFile(p12File, Buffer.from(auth.clientCertP12Base64, 'base64'));
        finalArgs.push('--config-option', `servers:global:ssl-client-cert-file=${p12File}`);
        if (auth.clientCertPassword !== undefined) {
          finalArgs.push('--config-option', `servers:global:ssl-client-cert-password=${auth.clientCertPassword}`);
        }
      }
    }
    try {
      return await this.spawnSvn(finalArgs, opts?.binaryStdout === true, opts?.timeoutMs);
    } finally {
      if (certDir) await rm(certDir, { recursive: true, force: true });
    }
  }

  private spawnSvn(
    args: string[],
    binaryStdout = false,
    timeoutMsOverride?: number,
  ): Promise<{ stdout: string | Buffer; stderr: string }> {
    const timeoutMs = timeoutMsOverride ?? this.opts.timeoutMs ?? SVN_TIMEOUT_MS;
    // I-2：argv 中两处明文凭据在命令串中脱敏——`--password` 的值、`--config-option` 值里的
    // `ssl-client-cert-password=` 段（mTLS 追加）。宿主 svn 1.9.3 无 --password-from-stdin，
    // argv 传递为既有约束，但错误对象/日志绝不能再携带明文——此处构造的 cmd 是
    // SvnError.command 的唯一来源
    const cmd = `${this.opts.binary ?? 'svn'} ${args.map((a, i) => maskArgForLog(a, args[i - 1])).join(' ')}`;
    return new Promise((resolve, reject) => {
      const child = spawn(this.opts.binary ?? 'svn', args, { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
      // stdout 收集原始字节、结束后整体解码：分块边界截断多字节序列（GBK/UTF-8 跨 chunk）必坏字；
      // binaryStdout 时保留 Buffer 给调用方自行判编码（见 decodeDiffBuffer）。
      // stderr 仍按字符串累加——svn 客户端消息在 LC_ALL=C.UTF-8 下为 ASCII，且只进错误对象
      const out: Buffer[] = [];
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new SvnError('other', `svn 命令超时（>${timeoutMs}ms 已 SIGKILL）`, stderr, cmd));
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => out.push(d));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (e) => { clearTimeout(timer); reject(new SvnError('other', e.message, stderr, cmd)); });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          const joined = Buffer.concat(out);
          return resolve({ stdout: binaryStdout ? joined : joined.toString('utf8'), stderr });
        }
        reject(classifySvnError(stderr, code ?? -1, cmd));
      });
    });
  }
}

/**
 * 命令串脱敏的单参数规则（spawnSvn 专用）：
 * 1. 前一个 argv 是 `--password` → 整值盖掉；
 * 2. `--config-option` 的值形如 `servers:<组>:ssl-client-cert-password=<密码>` → 只盖密码段，
 *    保留键名（排障需要知道带了哪个配置项）；
 * 3. 其余含空白/引号的参数 JSON 引号化，保持 shell 展示语义。
 */
function maskArgForLog(a: string, prev: string | undefined): string {
  if (prev === '--password') return '***';
  const m = /^(servers:[^:]+:ssl-client-cert-password=)(.+)$/.exec(a);
  if (m) return `${m[1]}***`;
  return /[\s"]/.test(a) ? JSON.stringify(a) : a;
}
