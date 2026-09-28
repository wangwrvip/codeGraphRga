/**
 * 客户端证书 p12 兼容转换（svn-weak-mtls-compat Task 3.1）。
 *
 * 背景与算法（Design Doc §8）：
 * - fgv100 一类旧 Windows CA 导出的 p12 用 RC2-40/SHA-1 加密；openssl 3 默认 provider
 *   已移除 RC2，宿主/容器的 openssl 3（svn 1.14 内嵌同款）读原件必失败。
 * - 为什么**两步法**而不是 `-legacy -export` 一步重打包：openssl 3.0 的 pkcs12 -export
 *   对 p12 **输入**仍走默认 provider 解私钥，加 -legacy 也报 "Could not read private key"
 *   （实测结论）；故先 `-legacy -nodes` 解成 PEM bundle，再以默认 provider 重新导出。
 * - 出口自证：转换产物必须能被**默认 provider**（无 -legacy）读回，防转换损坏静默入库。
 * - 错误统一文案、不细分「密码错 / 文件坏 / 转换失败」：防探测（api 直接以此回 400，
 *   细分等于向任意请求方泄露证书健康状况）；脱敏 debug 只进服务端日志、不回传客户端。
 * - 中间文件（原件、PEM bundle、重打包产物）全部写 mkdtemp 临时目录（tmpfs），finally
 *   整目录删除——明文/私钥不落持久盘（同 client.ts 证书物化段 M-4 惯例）。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** P12Error 统一文案：不细分「密码错」与「文件坏」，防探测（api 直接以此回 400） */
export const P12_UNREADABLE_MSG = '客户端证书 p12 无法读取：密码错误或文件损坏';

/** 密码错 / 非 p12 / 损坏 / 转换或自证失败一律此错误；debug（脱敏命令串 + stderr 截断）只进服务端日志 */
export class P12Error extends Error {
  constructor(public readonly debug?: { cmd: string; stderr: string }) {
    super(P12_UNREADABLE_MSG);
    this.name = 'P12Error';
  }
}

/** openssl CLI 缺失（spawn ENOENT）：api 捕获后降级 pass-through（原样入库，沿用旧行为） */
export class OpensslMissingError extends Error {
  readonly code = 'OPENSSL_MISSING' as const;
  constructor() {
    super('openssl CLI 不可用（spawn ENOENT），无法探测/转换客户端证书 p12');
    this.name = 'OpensslMissingError';
  }
}

/** 按 code 判定（不依赖 instanceof，跨模块实例仍可判） */
export function isOpensslMissing(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'OPENSSL_MISSING';
}

/** p12 命令串脱敏的单参数规则（参照 client.ts maskArgForLog 惯例）：
 * 1. 前一个 argv 是 -passin/-passout → 整值盖掉；
 * 2. 兜底：以 pass: 开头的值 → 盖成 pass:***（相邻关系丢失时也不漏）；
 * 3. 其余含空白/引号的参数 JSON 引号化。 */
export function maskP12ArgForLog(a: string, prev: string | undefined): string {
  if (prev === '-passin' || prev === '-passout') return '***';
  if (a.startsWith('pass:')) return 'pass:***';
  return /[\s"]/.test(a) ? JSON.stringify(a) : a;
}

export interface PrepareP12Options { opensslBin?: string; timeoutMs?: number }

const DEFAULT_OPENSSL_BIN = 'openssl';
const DEFAULT_TIMEOUT_MS = 10_000;
const STDERR_MAX_CHARS = 400;

/**
 * 探测并按需转换客户端证书 p12（RC2 老加密 → openssl 3 默认的 AES-256/SHA-256）。
 *
 * 流程：默认 probe（可读 ⇒ 原件直通 converted:false，零转换开销）→ legacy probe
 * （可读 ⇒ 老加密进两步法；仍失败 ⇒ 密码错/非 p12/损坏，统一 P12Error）→
 * `-legacy -nodes` 解 PEM → 拆 key/cert/chain → 默认 provider 重新 `-export` →
 * 出口自证后返回 converted:true。无密码 p12 用空密码串（pass:），与 openssl 语义一致。
 */
export async function prepareClientCertP12(
  p12: Buffer,
  password: string | undefined,
  opts?: PrepareP12Options,
): Promise<{ buffer: Buffer; converted: boolean }> {
  const bin = opts?.opensslBin ?? DEFAULT_OPENSSL_BIN;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runOpts = { opensslBin: bin, timeoutMs };
  const passArg = `pass:${password ?? ''}`;

  const dir = await mkdtemp(join(tmpdir(), 'kb-p12-'));
  try {
    const inFile = join(dir, 'in.p12');
    await writeFile(inFile, p12);

    // ① 默认 probe（无 -legacy）：现代 AES 直通
    const probeArgs = ['pkcs12', '-info', '-in', inFile, '-passin', passArg, '-noout'];
    if ((await runOpenssl(probeArgs, runOpts)).ok) return { buffer: p12, converted: false };

    // ② legacy probe：可读 ⇒ 老加密，进两步法；仍失败 ⇒ 统一出口（密码错/非 p12/损坏不区分）
    const legacyProbeArgs = [...probeArgs, '-legacy'];
    const legacyProbe = await runOpenssl(legacyProbeArgs, runOpts);
    if (!legacyProbe.ok) throw fail(bin, legacyProbeArgs, legacyProbe.stderr);

    // ③ 两步法第一步：老 provider 解出 PEM bundle（私钥 + 实体证书 + 链）
    const bundleFile = join(dir, 'bundle.pem');
    const unpackArgs = ['pkcs12', '-legacy', '-in', inFile, '-passin', passArg, '-nodes', '-out', bundleFile];
    const unpack = await runOpenssl(unpackArgs, runOpts);
    if (!unpack.ok) throw fail(bin, unpackArgs, unpack.stderr);

    // ④ 拆块：第一个含 PRIVATE KEY 的块为私钥（兼容 PKCS#8/PKCS#1）；CERTIFICATE 块首者为实体证书、其余为链
    const blocks = splitPemBlocks(await readFile(bundleFile, 'utf8'));
    const key = blocks.find((b) => b.label.includes('PRIVATE KEY'));
    const certs = blocks.filter((b) => b.label === 'CERTIFICATE');
    if (!key || certs.length === 0) {
      throw new P12Error({ cmd: maskedCmd(bin, unpackArgs), stderr: 'PEM 拆分失败：bundle 中缺少私钥块或证书块' });
    }
    const keyFile = join(dir, 'key.pem');
    const certFile = join(dir, 'cert.pem');
    const chainFile = join(dir, 'chain.pem');
    await writeFile(keyFile, `${key.text}\n`);
    await writeFile(certFile, `${certs[0].text}\n`);
    const hasChain = certs.length > 1;
    if (hasChain) await writeFile(chainFile, `${certs.slice(1).map((c) => c.text).join('\n')}\n`);

    // ⑤ 两步法第二步：默认 provider 重新导出（openssl 3 默认输出即 AES-256/SHA-256）
    const aesFile = join(dir, 'aes.p12');
    const repackArgs = [
      'pkcs12', '-export', '-inkey', keyFile, '-in', certFile,
      ...(hasChain ? ['-certfile', chainFile] : []),
      '-name', 'kb-client', '-passout', passArg, '-out', aesFile,
    ];
    const repack = await runOpenssl(repackArgs, runOpts);
    if (!repack.ok) throw fail(bin, repackArgs, repack.stderr);

    // ⑥ 出口自证：转换件必须能被默认 provider（无 -legacy）读回，防转换损坏静默入库
    const aes = await readFile(aesFile);
    const verifyArgs = ['pkcs12', '-info', '-in', aesFile, '-passin', passArg, '-noout'];
    const verify = await runOpenssl(verifyArgs, runOpts);
    if (!verify.ok) throw fail(bin, verifyArgs, verify.stderr);
    return { buffer: aes, converted: true };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 脱敏命令串（runOpenssl 与主流程抛错共用；密码绝不落错误对象） */
function maskedCmd(bin: string, args: string[]): string {
  return `${bin} ${args.map((a, i) => maskP12ArgForLog(a, args[i - 1])).join(' ')}`;
}

/** 统一构造主流程的 P12Error（cmd 脱敏 + stderr 截断 400 字符） */
function fail(bin: string, args: string[], stderr: string): P12Error {
  return new P12Error({ cmd: maskedCmd(bin, args), stderr: stderr.slice(0, STDERR_MAX_CHARS) });
}

/**
 * spawn 语义（同 client.ts:spawnSvn 惯例，不导出）：
 * - `ok` = exit code 0；stdout 不收集（全部子命令的产物走文件）；
 * - 非 0 退出码**不 reject**（resolve {ok:false}）——probe 语义里「默认 provider 读不出
 *   RC2」是控制流不是异常；
 * - 超时 SIGKILL 并 reject P12Error；spawn error 的 ENOENT → OpensslMissingError。
 */
function runOpenssl(
  args: string[],
  opts: Required<Pick<PrepareP12Options, 'opensslBin' | 'timeoutMs'>>,
): Promise<{ ok: boolean; stderr: string }> {
  const cmd = maskedCmd(opts.opensslBin, args);
  return new Promise((resolve, reject) => {
    const child = spawn(opts.opensslBin, args, { env: { ...process.env, LC_ALL: 'C.UTF-8' } });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new P12Error({ cmd, stderr: stderr.slice(0, STDERR_MAX_CHARS) }));
    }, opts.timeoutMs);
    // stdout 不收集但必须排水：子进程写满管道缓冲会卡死到超时
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') reject(new OpensslMissingError());
      else reject(new P12Error({ cmd, stderr: stderr.slice(0, STDERR_MAX_CHARS) }));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, stderr });
    });
  });
}

/** 拆 openssl 3 `-nodes` 解出的 PEM bundle：全局匹配 BEGIN/END 块，收集 {label, text} */
function splitPemBlocks(pem: string): Array<{ label: string; text: string }> {
  const blocks: Array<{ label: string; text: string }> = [];
  const re = /-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?-----END \1-----/g;
  for (let m = re.exec(pem); m !== null; m = re.exec(pem)) blocks.push({ label: m[1], text: m[0] });
  return blocks;
}
