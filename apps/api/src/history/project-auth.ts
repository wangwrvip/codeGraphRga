import { createCredentialCipher, type CipherTriple, type PlatformConfig } from '@kb/shared';
import type { SvnAuth } from '@kb/svn-client';
import type { ProjectRow } from '../common/project-row';

/** api 侧凭据解密（worker resolveAuth 的 api 版）：密文 → SvnAuth；匿名项目 undefined；
 *  有密文但主密钥不可用 → CredentialUnavailableError（列表降级吞掉 / diff 503）。 */
export class CredentialUnavailableError extends Error {}

export function decryptProjectAuth(cfg: PlatformConfig, row: ProjectRow): SvnAuth | undefined {
  if (!row.cred_enc) return undefined;
  if (!cfg.masterKey) throw new CredentialUnavailableError('未配置 KB_MASTER_KEY，无法解密项目凭据');
  const cipher = createCredentialCipher(cfg.masterKey);
  const plain = cipher.decrypt({ enc: row.cred_enc, iv: row.cred_iv as string, tag: row.cred_tag as string });
  const { username, password } = JSON.parse(plain) as { username: string; password: string };
  let certPem: string | undefined;
  if (row.has_cert && row.cert_enc) {
    const t: CipherTriple = { enc: row.cert_enc, iv: row.cert_iv as string, tag: row.cert_tag as string };
    certPem = cipher.decrypt(t);
  }
  return { username: username || undefined, password, certPem };
}
