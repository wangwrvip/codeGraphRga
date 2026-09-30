import type { DataSource } from 'typeorm';
import { logWarn } from '../logger';

/** 启动保护：KB_MASTER_KEY 缺失且库中已有密文 → 抛错拒启，不得以空密钥降级运行 */
export async function assertMasterKeyUsable(ds: DataSource, masterKey: string | undefined): Promise<void> {
  let hasCiphertext = false;
  try {
    const r: Array<{ yes: boolean }> = await ds.query(
      `SELECT EXISTS(SELECT 1 FROM projects WHERE cred_enc IS NOT NULL OR cert_enc IS NOT NULL) AS yes`,
    );
    hasCiphertext = r[0]?.yes === true;
  } catch {
    // 表尚未创建（全新库未迁移）：视为无密文，迁移流程会另行把关
  }
  if (masterKey && Buffer.from(masterKey, 'base64').length !== 32) {
    throw new Error('[启动失败] KB_MASTER_KEY 不是 32 字节 base64。生成：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"');
  }
  if (!masterKey && hasCiphertext) {
    throw new Error('[启动失败] 检测到数据库中已有加密凭据，但未配置 KB_MASTER_KEY，拒绝以空密钥启动。生成：node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"');
  }
  if (!masterKey) {
    logWarn('master-key', '未配置 KB_MASTER_KEY：当前库无加密凭据故允许启动，但创建带凭据的项目会失败');
  }
}
