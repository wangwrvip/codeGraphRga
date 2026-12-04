import { describe, expect, it, vi } from 'vitest';
import { migrations } from '../data-source';
import { ReviewShareToken1760000000021 } from './1760000000021-ReviewShareToken';

describe('迁移 1760000000021-ReviewShareToken', () => {
  it('up 在 reviews 上加两列，并对非 NULL hash 建部分唯一索引', async () => {
    const q = { query: vi.fn(async () => undefined) };
    await new ReviewShareToken1760000000021().up(q as never);
    const sql = q.query.mock.calls.map((c) => String(c[0])).join('\n');

    expect(sql).toMatch(/ALTER TABLE reviews ADD COLUMN share_token_hash TEXT/);
    expect(sql).toMatch(/ALTER TABLE reviews ADD COLUMN share_token_created_at TIMESTAMPTZ/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX ux_reviews_share_token_hash ON reviews\(share_token_hash\)/);
    expect(sql).toMatch(/WHERE share_token_hash IS NOT NULL/);
  });

  it('down 幂等删索引与两列', async () => {
    const q = { query: vi.fn(async () => undefined) };
    await new ReviewShareToken1760000000021().down(q as never);
    const sql = q.query.mock.calls.map((c) => String(c[0])).join('\n');

    expect(sql).toMatch(/DROP INDEX IF EXISTS ux_reviews_share_token_hash/);
    expect(sql).toMatch(/ALTER TABLE reviews DROP COLUMN IF EXISTS share_token_created_at/);
    expect(sql).toMatch(/ALTER TABLE reviews DROP COLUMN IF EXISTS share_token_hash/);
  });

  it('迁移已注册到全局 migrations 数组', () => {
    expect(migrations).toContain(ReviewShareToken1760000000021);
  });
});
