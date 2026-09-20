import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { MCP_PAT_PREFIX } from '@kb/shared';
import { generatePat, hashPat, verifyPat } from './pat';

/**
 * pat.ts 用例（T5）：token 生成/哈希为纯函数直测；verifyPat 用 fake ds（不连真库），
 * query 记录入参、按返回值表逐次出队（第 1 次按 hash 的 SELECT，第 2 次才是 last_used_at 节流 UPDATE）。
 * 安全语义红线：verifyPat 失败一律 null（查无/已吊销不区分，不泄露存在性）；
 * 节流写距上次 ≥60s 才 UPDATE，且不判返回计数（raw UPDATE 返回 [rows, rowCount] 形态陷阱）。
 */

const NOW = new Date('2026-09-20T08:00:00.000Z');
const nowFixed = () => NOW;
const secondsAgo = (s: number) => new Date(NOW.getTime() - s * 1000);

/** fake ds：query 为 vi.fn，返回值按 returnses 逐次出队，空了回 [] */
function makeDs(returnses: unknown[][]) {
  const query = vi.fn(async () => returnses.shift() ?? []);
  return { ds: { query } as unknown as DataSource, query };
}

/** verifyPat SELECT 的有效未吊销行（JOIN users 后的形状） */
function validRow(lastUsedAt: Date | null): unknown[] {
  return [{ id: 7, user_id: 3, username: 'tester', role: 'user', revoked_at: null, last_used_at: lastUsedAt }];
}

describe('generatePat / hashPat：token 形态与确定性', () => {
  it('token 以 kbp_ 开头、总长 47（4+43）、仅 base64url 字符集；hash=sha256(token) 十六进制 64 位；prefix=明文前 8 位', () => {
    const g = generatePat();
    expect(g.token.startsWith(MCP_PAT_PREFIX)).toBe(true);
    expect(g.token).toHaveLength(47);
    expect(g.token).toMatch(/^kbp_[A-Za-z0-9_-]{43}$/);
    expect(g.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(g.hash).toBe(createHash('sha256').update(g.token, 'utf8').digest('hex'));
    expect(g.prefix).toBe(g.token.slice(0, 8));
  });

  it('hashPat 与 generatePat().hash 一致，且对任意输入都产出 64 位十六进制', () => {
    const g = generatePat();
    expect(hashPat(g.token)).toBe(g.hash);
    expect(hashPat('任意串')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('generatePat 两次生成不相等（随机性）', () => {
    expect(generatePat().token).not.toBe(generatePat().token);
  });
});

describe('verifyPat：fake ds 不连真库', () => {
  it('有效未吊销行 → PatIdentity 正确；last_used_at 距上次 ≥60s → 发生节流 UPDATE', async () => {
    const { ds, query } = makeDs([validRow(secondsAgo(61)), []]);
    const identity = await verifyPat(ds, 'kbp_whatever', nowFixed);
    expect(identity).toEqual({ patId: 7, userId: 3, username: 'tester', role: 'user' });
    // 第 1 次是按 hash 的 SELECT，第 2 次才是 last_used_at 的 UPDATE
    expect(query).toHaveBeenCalledTimes(2);
    expect(String(query.mock.calls[0][0])).toContain('personal_access_tokens');
    const updateSql = String(query.mock.calls[1][0]);
    expect(updateSql).toContain('UPDATE');
    expect(updateSql).toContain('last_used_at');
  });

  it('last_used_at 距上次 <60s → 只 SELECT 不 UPDATE（节流生效）', async () => {
    const { ds, query } = makeDs([validRow(secondsAgo(30))]);
    expect(await verifyPat(ds, 'kbp_whatever', nowFixed)).not.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('last_used_at 为 NULL（从未使用）→ 也写 last_used_at（首次使用即记账）', async () => {
    const { ds, query } = makeDs([validRow(null), []]);
    expect(await verifyPat(ds, 'kbp_whatever', nowFixed)).not.toBeNull();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('hash 查无行 → null，且不发起 UPDATE（失败只有一种答案，不泄露存在性）', async () => {
    const { ds, query } = makeDs([[]]);
    expect(await verifyPat(ds, 'kbp_missing', nowFixed)).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('revoked_at 非空 → null，与查无行同答案，且不发起 UPDATE', async () => {
    const revoked = makeDs([[{ id: 7, user_id: 3, username: 'tester', role: 'user', revoked_at: secondsAgo(5), last_used_at: secondsAgo(120) }]]);
    expect(await verifyPat(revoked.ds, 'kbp_revoked', nowFixed)).toBeNull();
    expect(revoked.query).toHaveBeenCalledTimes(1);
  });
});
