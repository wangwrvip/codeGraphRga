import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface CipherTriple { enc: string; iv: string; tag: string }

export interface CredentialCipher {
  encrypt(plaintext: string): CipherTriple;
  decrypt(triple: CipherTriple): string;
}

export function createCredentialCipher(masterKeyBase64: string): CredentialCipher {
  const key = Buffer.from(masterKeyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error(
      `KB_MASTER_KEY 必须是 32 字节的 base64（当前解码后 ${key.length} 字节）。` +
      `生成：node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
    );
  }
  return {
    encrypt(plaintext: string): CipherTriple {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return { enc: enc.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
    },
    decrypt({ enc, iv, tag }: CipherTriple): string {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(enc, 'base64')), decipher.final()]).toString('utf8');
    },
  };
}

export type MasterKeyDecision = 'ok' | 'ok-no-ciphertext' | 'refuse';

/** 主密钥缺失时：库中有密文 → refuse（拒启）；无密文 → 可启动但告警 */
export function masterKeyDecision(masterKeyBase64: string | undefined, hasCiphertext: boolean): MasterKeyDecision {
  if (masterKeyBase64 && Buffer.from(masterKeyBase64, 'base64').length === 32) return 'ok';
  return hasCiphertext ? 'refuse' : 'ok-no-ciphertext';
}
