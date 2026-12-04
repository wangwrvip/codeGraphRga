import { describe, expect, it, vi } from 'vitest';
import { migrations } from '../data-source';
import { NotificationResendPayload1760000000022 } from './1760000000022-NotificationResendPayload';

describe('迁移 1760000000022-NotificationResendPayload', () => {
  it('up 给 notifications 加可空 JSONB resend_payload', async () => {
    const q = { query: vi.fn(async () => undefined) };
    await new NotificationResendPayload1760000000022().up(q as never);
    const sql = String(q.query.mock.calls[0][0]);
    expect(sql).toMatch(/ALTER TABLE notifications ADD COLUMN resend_payload JSONB/);
  });

  it('down 幂等删列', async () => {
    const q = { query: vi.fn(async () => undefined) };
    await new NotificationResendPayload1760000000022().down(q as never);
    expect(String(q.query.mock.calls[0][0])).toMatch(/DROP COLUMN IF EXISTS resend_payload/);
  });

  it('迁移已注册到全局 migrations 数组', () => {
    expect(migrations).toContain(NotificationResendPayload1760000000022);
  });
});
