import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { authenticate, extractBearer } from './auth';

/**
 * auth.ts 用例（T11）：extractBearer 纯函数直测；authenticate 用 fake ds 注入 verifyPat 替身
 * （不连真库，query 返回值表逐次出队）。安全语义红线：鉴权失败一律 null（无 Bearer / 查无 /
 * 已吊销 / 底层异常不区分），上层控制器只回同一个 401 {"error":"invalid_token"}，不泄露存在性。
 */

/** fake ds：query 为 vi.fn，返回值按 returnses 逐次出队，空了回 [] */
function makeDs(returnses: unknown[][]) {
  const query = vi.fn(async () => returnses.shift() ?? []);
  return { ds: { query } as unknown as DataSource, query };
}

/** verifyPat SELECT 的有效未吊销行（JOIN users 后的形状） */
function validRow(): unknown[] {
  return [{ id: 7, user_id: 3, username: 'tester', role: 'user', revoked_at: null, last_used_at: null }];
}

describe('extractBearer：Authorization 头解析', () => {
  it("'Bearer kbp_x' → 'kbp_x'；'bearer x'/undefined/'Basic x' → null（scheme 大小写敏感）", () => {
    expect(extractBearer('Bearer kbp_x')).toBe('kbp_x');
    expect(extractBearer('bearer x')).toBeNull();
    expect(extractBearer(undefined)).toBeNull();
    expect(extractBearer('Basic x')).toBeNull();
  });
});

describe('authenticate：verifyPat 包装的统一 null 语义', () => {
  it('查无行 → null；底层抛错 → null；命中未吊销行 → 透传 PatIdentity；无 Bearer 时连查询都不发起', async () => {
    // 查无行（含已吊销同语义）→ null
    const empty = makeDs([[]]);
    expect(await authenticate(empty.ds, 'Bearer kbp_ok')).toBeNull();
    // 底层异常（如连接失败）也收敛为 null——"任何失败 → null"
    const throwing = {
      query: vi.fn(async () => {
        throw new Error('注入的底层失败');
      }),
    } as unknown as DataSource;
    expect(await authenticate(throwing, 'Bearer kbp_x')).toBeNull();
    // 命中未吊销行 → 身份透传（userId 只来自这里，绝不取请求体）
    const hit = makeDs([validRow(), []]);
    expect(await authenticate(hit.ds, 'Bearer kbp_ok')).toEqual({ patId: 7, userId: 3, username: 'tester', role: 'user' });
    // 无 Bearer → 直接 null，不发起任何 ds 查询
    const idle = makeDs([]);
    expect(await authenticate(idle.ds, undefined)).toBeNull();
    expect(idle.query).not.toHaveBeenCalled();
  });
});
