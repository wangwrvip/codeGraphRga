import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * notification-resend-email：通知中心「重发失败邮件」需要保存原始邮件载荷。
 *
 * 只加一列可空 JSONB：评审报告邮件兜底站内信写入时保存 `{kind,address,title,body,url}`，
 * 重发接口原样复用；存量通知保持 NULL，按正文解析兼容。
 * 列表查询只取 `resend_payload IS NOT NULL` 推导 canResend，绝不把载荷带回 API。
 * 回滚 = 删列；已重发的历史不受影响。
 */
export class NotificationResendPayload1760000000022 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE notifications ADD COLUMN resend_payload JSONB`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE notifications DROP COLUMN IF EXISTS resend_payload`);
  }
}
