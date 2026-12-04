import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { REVIEW_SHARE_TOKEN_PREFIX } from '@kb/shared';
import { generateShareToken, hashShareToken, rotateShareToken, verifyShareToken } from './review-share-token';

/**
 * review-share-token 用例：生成/哈希是纯函数直测；verify/rotate 用 fake ds（不连真库）。
 * 安全红线：库内只有 sha256；查无/空 token 一律 null；rotate 只写 hash 与创建时间。
 */
const NOW = new Date('2026-12-03T09:00:00.000Z');

function makeDs(returnses: unknown[][]) {
  const query = vi.fn(async () => returnses.shift() ?? []);
  return { ds: { query } as unknown as DataSource, query };
}

describe('generateShareToken / hashShareToken', () => {
  it('token 以 kbr_ 开头、总长 47、仅 base64url；hash=sha256(token) 64 位十六进制', () => {
    const g = generateShareToken();
    expect(g.token.startsWith(REVIEW_SHARE_TOKEN_PREFIX)).toBe(true);
    expect(g.token).toHaveLength(47);
    expect(g.token).toMatch(/^kbr_[A-Za-z0-9_-]{43}$/);
    expect(g.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(g.hash).toBe(createHash('sha256').update(g.token, 'utf8').digest('hex'));
  });

  it('两次生成不相等（随机性）', () => {
    expect(generateShareToken().token).not.toBe(generateShareToken().token);
  });

  it('hashShareToken 对任意输入稳定产出 64 位十六进制', () => {
    expect(hashShareToken('任意串')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashShareToken('任意串')).toBe(hashShareToken('任意串'));
  });
});

describe('verifyShareToken', () => {
  it('命中 → 返回评审 id（数字）', async () => {
    const { ds, query } = makeDs([[{ id: '125' }]]);
    await expect(verifyShareToken(ds, 'kbr_whatever')).resolves.toBe(125);
    expect(String(query.mock.calls[0][0])).toContain('reviews');
    expect(query.mock.calls[0][1]).toEqual([hashShareToken('kbr_whatever')]);
  });

  it('查无行 → null（不区分原因）', async () => {
    const { ds } = makeDs([[]]);
    await expect(verifyShareToken(ds, 'kbr_nope')).resolves.toBeNull();
  });

  it('空串 / 非字符串 → null 且不查库', async () => {
    const { ds, query } = makeDs([]);
    await expect(verifyShareToken(ds, '')).resolves.toBeNull();
    await expect(verifyShareToken(ds, undefined as unknown as string)).resolves.toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});

describe('rotateShareToken', () => {
  it('生成并返回明文；落库只有 hash 与创建时间，明文不出现在 SQL 参数里', async () => {
    const { ds, query } = makeDs([[]]);
    const token = await rotateShareToken(ds, 125, () => NOW);

    expect(token).toMatch(/^kbr_[A-Za-z0-9_-]{43}$/);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(String(sql)).toMatch(/UPDATE reviews SET share_token_hash = \$2, share_token_created_at = \$3 WHERE id = \$1/);
    expect(params[0]).toBe(125);
    expect(params[1]).toBe(hashShareToken(token));
    expect(params[2]).toBe(NOW);
    expect(params).not.toContain(token);
  });
});
