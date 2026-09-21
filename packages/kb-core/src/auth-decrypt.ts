import { createCredentialCipher, type CipherTriple, type PlatformConfig } from '@kb/shared';
import type { SvnAuth } from '@kb/svn-client';
import type { ProjectRow } from './project';

/** api 侧凭据解密（worker resolveAuth 的 api 版）：密文 → SvnAuth；匿名项目 undefined；
 *  有密文但主密钥不可用 → CredentialUnavailableError（列表降级吞掉 / diff 503）。 */
export class CredentialUnavailableError extends Error {}

/**
 * cred blob JSON → SvnAuth 的解析（api 与 worker 的 4 个解密点共用，防各处口径漂移）。
 *
 * blob 自 mTLS 支持起收敛为单三元组存全部 5 字段：
 * `{username, password, caPem, clientCertP12Base64, clientCertPassword}`。两条兼容读：
 * - 旧字段名 `certPem` 读作 `caPem`（改名 caPem 前若曾以新结构+旧键名写入）；
 * - 旧存储形态把证书放独立三元组（cert_enc 等），那不由本函数处理——见 decryptProjectAuth
 *   与 worker 各 resolveAuth 的回退分支。
 */
export function parseCredBlob(plaintext: string): SvnAuth {
  const raw = JSON.parse(plaintext) as Partial<
    Record<'username' | 'password' | 'caPem' | 'certPem' | 'clientCertP12Base64' | 'clientCertPassword', string>
  >;
  return {
    username: raw.username || undefined,
    password: raw.password,
    // 旧字段名 certPem 兼容读作 caPem（见函数注释）
    caPem: raw.caPem ?? raw.certPem,
    clientCertP12Base64: raw.clientCertP12Base64,
    clientCertPassword: raw.clientCertPassword,
  };
}

export function decryptProjectAuth(cfg: PlatformConfig, row: ProjectRow): SvnAuth | undefined {
  if (!row.cred_enc) return undefined;
  if (!cfg.masterKey) throw new CredentialUnavailableError('未配置 KB_MASTER_KEY，无法解密项目凭据');
  const cipher = createCredentialCipher(cfg.masterKey);
  const plain = cipher.decrypt({ enc: row.cred_enc, iv: row.cred_iv as string, tag: row.cred_tag as string });
  const auth = parseCredBlob(plain);
  // 旧存储形态回退：证书曾单独存三元组（mTLS 前的 prepareCert 产物）。新写入一律进 blob，
  // 这里的回退只为不丢旧数据（2026-09 实查库中无此类行，纯防御）。
  if (!auth.caPem && row.has_cert && row.cert_enc) {
    const t: CipherTriple = { enc: row.cert_enc, iv: row.cert_iv as string, tag: row.cert_tag as string };
    auth.caPem = cipher.decrypt(t);
  }
  return auth;
}
