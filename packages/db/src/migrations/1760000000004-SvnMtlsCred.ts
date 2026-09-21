import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * svn-mtls-cred：SVN 项目凭据的完整 mTLS 支持，存储层只需一个回显布尔列。
 *
 * 凭据材料本身**不加列**：mTLS 起全部收敛进既有的 cred_* 单三元组 blob
 * （结构 {username,password,caPem,clientCertP12Base64,clientCertPassword}，api 加密 / worker 解密），
 * 这样 p12 与其密码不引入第二份密文布局，解密点（api 的 decryptProjectAuth + worker 三处
 * resolveAuth）只认一个 blob；旧的 cert_* 三元组保留不动，仅作旧数据兼容读
 * （2026-09 实查生产库 cred_enc 全空，无迁移负担）。
 *
 * has_client_cert 与既有 has_cert 一样，只是「列表/详情回显用布尔」——不解密就无法从
 * blob 派生它，而回显路径刻意不解密（凭据不出 API），所以落一列。
 */
export class SvnMtlsCred1760000000004 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects ADD COLUMN has_client_cert BOOLEAN NOT NULL DEFAULT false`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE projects DROP COLUMN IF EXISTS has_client_cert`);
  }
}
