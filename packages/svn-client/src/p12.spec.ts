/**
 * p12 转换模块特征测试（characterization，svn-weak-mtls-compat Task 3.2）。
 *
 * 被测模块为 Task 3.1（提交 7e63d89）已实现行为，本文件补特征测试固化既有行为，
 * 无先行失败面（RED 豁免依协调者裁定 R2）。
 *
 * 结构约定（vitest 2.1.9 教训：describe.skipIf 的 describe 体在收集期仍会执行）：
 * - 模块顶层只有 spawnSync 纯命令探测，零文件系统副作用；
 * - 全部 fixture 生成（mkdtemp / openssl 写文件）只放 beforeAll，afterAll 整目录清理；
 * - 不依赖 openssl 的用例放独立 describe（不套 skipIf），openssl 缺失的环境也要跑。
 *
 * fixture 一律哑密码 DUMMY_PW，绝不使用真实凭据；转换闭环复核用 openssl CLI 独立执行，
 * 不复用被测模块自身。
 */
import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { P12Error, P12_UNREADABLE_MSG, isOpensslMissing, maskP12ArgForLog, prepareClientCertP12 } from './p12';

const run = promisify(execFile);
/** 哑密码：仅用于测试 fixture，绝不使用真实凭据 */
const DUMMY_PW = 'testpass1234';

/** 同步探测：openssl 存在且 legacy provider 可加载（RC2 依赖）。纯命令探测、零文件副作用。 */
const OPENSSL_OK = (() => {
  const v = spawnSync('openssl', ['version'], { stdio: 'ignore', timeout: 5000 });
  if (v.error || v.status !== 0) return false;
  const legacy = spawnSync('openssl', ['list', '-providers', '-provider', 'legacy'], { stdio: 'ignore', timeout: 5000 });
  return legacy.status === 0;
})();

describe.skipIf(!OPENSSL_OK)('prepareClientCertP12（依赖 openssl CLI + legacy provider，缺失时跳过）', () => {
  let dir = '';
  let certPem = '';
  let rc2P12: Buffer;
  let aesP12: Buffer;
  let chainRc2P12: Buffer;
  let emptyRc2P12: Buffer;
  let emptyAesP12: Buffer;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kb-p12-spec-'));
    // 基础 fixture：自签证书（CN=kbtest）+ RC2（-legacy）/ AES（默认）两种 p12
    const key = join(dir, 'key.pem');
    certPem = join(dir, 'cert.pem');
    await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', key, '-out', certPem,
      '-days', '1', '-nodes', '-subj', '/CN=kbtest']);
    await run('openssl', ['pkcs12', '-export', '-legacy', '-inkey', key, '-in', certPem,
      '-name', 'kb-client', '-passout', `pass:${DUMMY_PW}`, '-out', join(dir, 'rc2.p12')]);
    await run('openssl', ['pkcs12', '-export', '-inkey', key, '-in', certPem,
      '-name', 'kb-client', '-passout', `pass:${DUMMY_PW}`, '-out', join(dir, 'aes.p12')]);

    // 链 fixture：自签 CA（kbtest-ca）签发实体证书（kbtest-chain），导出含 2 证书的 RC2 p12
    const caKey = join(dir, 'ca.key');
    const caCrt = join(dir, 'ca.crt');
    const entKey = join(dir, 'ent.key');
    const entCsr = join(dir, 'ent.csr');
    const entCrt = join(dir, 'ent.crt');
    await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', caKey, '-out', caCrt,
      '-days', '1', '-nodes', '-subj', '/CN=kbtest-ca']);
    await run('openssl', ['req', '-newkey', 'rsa:2048', '-keyout', entKey, '-out', entCsr,
      '-days', '1', '-nodes', '-subj', '/CN=kbtest-chain']);
    await run('openssl', ['x509', '-req', '-in', entCsr, '-CA', caCrt, '-CAkey', caKey,
      '-CAcreateserial', '-days', '1', '-out', entCrt]);
    await run('openssl', ['pkcs12', '-export', '-legacy', '-inkey', entKey, '-in', entCrt,
      '-certfile', caCrt, '-name', 'kb-client', '-passout', `pass:${DUMMY_PW}`, '-out', join(dir, 'chain-rc2.p12')]);

    // 空密码 fixture（-passout pass: ⇒ 空密码）：legacy 与 modern 各一
    await run('openssl', ['pkcs12', '-export', '-legacy', '-inkey', key, '-in', certPem,
      '-name', 'kb-client', '-passout', 'pass:', '-out', join(dir, 'empty-rc2.p12')]);
    await run('openssl', ['pkcs12', '-export', '-inkey', key, '-in', certPem,
      '-name', 'kb-client', '-passout', 'pass:', '-out', join(dir, 'empty-aes.p12')]);

    rc2P12 = await readFile(join(dir, 'rc2.p12'));
    aesP12 = await readFile(join(dir, 'aes.p12'));
    chainRc2P12 = await readFile(join(dir, 'chain-rc2.p12'));
    emptyRc2P12 = await readFile(join(dir, 'empty-rc2.p12'));
    emptyAesP12 = await readFile(join(dir, 'empty-aes.p12'));
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('modern p12 直通：默认 probe 可读 ⇒ converted:false 且原 buffer 原样返回', async () => {
    const r = await prepareClientCertP12(aesP12, DUMMY_PW);
    expect(r.converted).toBe(false);
    expect(r.buffer.equals(aesP12)).toBe(true);
  });

  it('legacy RC2 判定 + 转换闭环：converted:true；转换件默认 provider 可读、密码保持、证书保留', async () => {
    const r = await prepareClientCertP12(rc2P12, DUMMY_PW);
    expect(r.converted).toBe(true);
    // 用 openssl CLI 独立复核转换件（promisify execFile 非 0 退出即 reject ⇒ 等价断言 exit 0）
    const conv = join(dir, 'conv.p12');
    await writeFile(conv, r.buffer);
    // ① 默认 provider（无 -legacy）info 读回 exit 0：转换件是 AES、密码保持
    await run('openssl', ['pkcs12', '-info', '-in', conv, '-passin', `pass:${DUMMY_PW}`, '-noout']);
    // ② 解 PEM：含证书块
    const pemOut = (await run('openssl', ['pkcs12', '-in', conv, '-passin', `pass:${DUMMY_PW}`, '-nodes'])).stdout;
    expect(pemOut).toContain('-----BEGIN CERTIFICATE-----');
    // ③ 拆出证书块，subject 与原 fixture cert.pem 的同命令输出一致（证书保留，不是别的证书）
    const block = pemOut.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)?.[0];
    expect(block).toBeTruthy();
    const convCert = join(dir, 'conv-cert.pem');
    await writeFile(convCert, block);
    const subjectOf = async (f: string): Promise<string> =>
      (await run('openssl', ['x509', '-in', f, '-noout', '-subject'])).stdout;
    const [convSubj, fixtureSubj] = await Promise.all([subjectOf(convCert), subjectOf(certPem)]);
    expect(convSubj).toBe(fixtureSubj);
  });

  it('链证书：实体+CA 的 RC2 p12（R5#1）⇒ converted:true 且转换件证书数保持 2', async () => {
    const r = await prepareClientCertP12(chainRc2P12, DUMMY_PW);
    expect(r.converted).toBe(true);
    const conv = join(dir, 'chain-conv.p12');
    await writeFile(conv, r.buffer);
    const pemOut = (await run('openssl', ['pkcs12', '-in', conv, '-passin', `pass:${DUMMY_PW}`, '-nodes'])).stdout;
    const certCount = pemOut.match(/-----BEGIN CERTIFICATE-----/g)?.length ?? 0;
    expect(certCount).toBe(2);
  });

  it('RC2 错密码：统一 P12Error，脱敏 cmd 不含任何明文密码', async () => {
    const e: unknown = await prepareClientCertP12(rc2P12, 'definitely-wrong')
      .then(() => undefined, (err: unknown) => err);
    expect(e).toBeInstanceOf(P12Error);
    expect((e as Error).message).toBe(P12_UNREADABLE_MSG);
    // 文案即对外行为（api 直接以此回 400），字面一并钉死
    expect(P12_UNREADABLE_MSG).toBe('客户端证书 p12 无法读取：密码错误或文件损坏');
    const cmd = (e as P12Error).debug?.cmd ?? '';
    expect(cmd).not.toContain(DUMMY_PW);
    expect(cmd).not.toContain('definitely-wrong');
  });

  it('modern p12 错密码（R5#3）：默认 + legacy 双 probe 皆败 ⇒ 同一统一 P12Error', async () => {
    const e: unknown = await prepareClientCertP12(aesP12, 'definitely-wrong')
      .then(() => undefined, (err: unknown) => err);
    expect(e).toBeInstanceOf(P12Error);
    expect((e as Error).message).toBe(P12_UNREADABLE_MSG);
  });

  it('垃圾字节：非 p12 内容同样统一 P12Error（不细分密码错/文件坏，防探测）', async () => {
    await expect(prepareClientCertP12(Buffer.from('this is not a p12 file at all'), 'x'))
      .rejects.toBeInstanceOf(P12Error);
  });

  it('undefined 密码（R5#2）：空密码 legacy p12 转换成功、空密码 modern p12 直通', async () => {
    const legacy = await prepareClientCertP12(emptyRc2P12, undefined);
    expect(legacy.converted).toBe(true);
    const modern = await prepareClientCertP12(emptyAesP12, undefined);
    expect(modern.converted).toBe(false);
    expect(modern.buffer.equals(emptyAesP12)).toBe(true);
  });
});

describe('p12 纯函数与缺失降级（不依赖 openssl CLI，任何环境都要跑）', () => {
  it('maskP12ArgForLog：-passin/-passout 邻值整盖、pass: 前缀兜底盖、普通参数原样、含空白/引号 JSON 化', () => {
    expect(maskP12ArgForLog('pass:sec', '-passin')).toBe('***');
    expect(maskP12ArgForLog('pass:sec', '-passout')).toBe('***');
    expect(maskP12ArgForLog('pass:sec', undefined)).toBe('pass:***');
    expect(maskP12ArgForLog('-in', 'whatever')).toBe('-in');
    expect(maskP12ArgForLog('a b"c', undefined)).toBe(JSON.stringify('a b"c'));
  });

  it('openssl 缺失（spawn ENOENT）：rejects 且 isOpensslMissing 判真、不是统一 P12Error（api 靠它降级直通）', async () => {
    const e: unknown = await prepareClientCertP12(Buffer.from('x'), 'y', { opensslBin: '/nonexistent/openssl-bin' })
      .then(() => undefined, (err: unknown) => err);
    expect(isOpensslMissing(e)).toBe(true);
    expect(e).not.toBeInstanceOf(P12Error);
  });
});
