import { describe, expect, it, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { DataSource } from 'typeorm';
import { SessionsGuard } from './sessions.guard';
import { REVIEW_SHARE_KEY, REVIEW_SHARE_HEADER } from './review-share.decorator';
import { IS_PUBLIC_KEY } from './public.decorator';

/**
 * SessionsGuard 的分享 token 分支（review-share-token）：
 * - token 是四个只读接口的权威凭据，命中且 id 匹配即放行（带不带会话都一样）；
 * - id 不匹配 → 404「项目不存在」；token 无效 → 回落到会话逻辑（无会话即 401）；
 * - 未标 @ReviewShareAccess 的接口完全不看 token，行为与改造前一致。
 */
function reflectorWith(meta: { public?: boolean; share?: boolean }): Reflector {
  return {
    getAllAndOverride: vi.fn((key: string) => {
      if (key === IS_PUBLIC_KEY) return meta.public;
      if (key === REVIEW_SHARE_KEY) return meta.share;
      return undefined;
    }),
  } as unknown as Reflector;
}

function makeDs(opts: { shareReviewId?: number | null; user?: { id: number; username: string; role: string; disabled: boolean } | null }) {
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('FROM reviews WHERE share_token_hash')) {
      return opts.shareReviewId == null ? [] : [{ id: opts.shareReviewId }];
    }
    if (sql.includes('FROM users WHERE id=')) {
      return opts.user ? [opts.user] : [];
    }
    return [];
  });
  return { ds: { query } as unknown as DataSource, query };
}

function ctxFor(req: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

const validUser = { id: 9, username: 'tester', role: 'user', disabled: false };

describe('SessionsGuard：分享 token 只读分支', () => {
  it('@ReviewShareAccess + 有效 token + 路径 id 匹配 → 放行并挂 reviewGuest，不查 users', async () => {
    const { ds, query } = makeDs({ shareReviewId: 125 });
    const guard = new SessionsGuard(reflectorWith({ share: true }), ds);
    const req: Record<string, unknown> = { headers: { [REVIEW_SHARE_HEADER]: 'kbr_abc' }, params: { id: '125' } };

    await expect(guard.canActivate(ctxFor(req))).resolves.toBe(true);
    expect(req.reviewGuest).toEqual({ reviewId: 125 });
    expect(req.user).toBeUndefined();
    expect(query.mock.calls.some((c) => String(c[0]).includes('FROM users'))).toBe(false);
  });

  it('token 有效但路径 id 不匹配 → 404「项目不存在」', async () => {
    const { ds } = makeDs({ shareReviewId: 125 });
    const guard = new SessionsGuard(reflectorWith({ share: true }), ds);
    const req: Record<string, unknown> = { headers: { [REVIEW_SHARE_HEADER]: 'kbr_abc' }, params: { id: '126' } };

    await expect(guard.canActivate(ctxFor(req))).rejects.toThrow('项目不存在');
    expect(req.reviewGuest).toBeUndefined();
  });

  it('token 无效且无会话 → 401，不挂 reviewGuest', async () => {
    const { ds } = makeDs({ shareReviewId: null });
    const guard = new SessionsGuard(reflectorWith({ share: true }), ds);
    const req: Record<string, unknown> = {
      headers: { [REVIEW_SHARE_HEADER]: 'kbr_bad' },
      params: { id: '125' },
      session: {},
    };

    await expect(guard.canActivate(ctxFor(req))).rejects.toThrow('未登录');
    expect(req.reviewGuest).toBeUndefined();
  });

  it('token 无效但有有效会话 → 回落到会话鉴权并放行', async () => {
    const { ds } = makeDs({ shareReviewId: null, user: validUser });
    const guard = new SessionsGuard(reflectorWith({ share: true }), ds);
    const req: Record<string, unknown> = {
      headers: { [REVIEW_SHARE_HEADER]: 'kbr_bad' },
      params: { id: '125' },
      session: { userId: 9 },
    };

    await expect(guard.canActivate(ctxFor(req))).resolves.toBe(true);
    expect(req.user).toEqual({ id: 9, username: 'tester', role: 'user' });
  });
});

describe('SessionsGuard：既有行为不变', () => {
  it('未标 @ReviewShareAccess 时携带 token 也无效，无会话 → 401', async () => {
    const { ds, query } = makeDs({ shareReviewId: 125 });
    const guard = new SessionsGuard(reflectorWith({ share: false }), ds);
    const req: Record<string, unknown> = {
      headers: { [REVIEW_SHARE_HEADER]: 'kbr_abc' },
      params: { id: '125' },
      session: {},
    };

    await expect(guard.canActivate(ctxFor(req))).rejects.toThrow('未登录');
    expect(query).not.toHaveBeenCalled();
  });

  it('@Public 直放且不查库', async () => {
    const { ds, query } = makeDs({});
    const guard = new SessionsGuard(reflectorWith({ public: true }), ds);

    await expect(guard.canActivate(ctxFor({ headers: {}, params: {} }))).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it('登录会话正常挂 req.user；停用账号 → 401', async () => {
    const { ds } = makeDs({ user: validUser });
    const guard = new SessionsGuard(reflectorWith({}), ds);
    const req: Record<string, unknown> = { headers: {}, session: { userId: 9 } };
    await expect(guard.canActivate(ctxFor(req))).resolves.toBe(true);
    expect(req.user).toEqual({ id: 9, username: 'tester', role: 'user' });

    const { ds: disabledDs } = makeDs({ user: { ...validUser, disabled: true } });
    const disabledGuard = new SessionsGuard(reflectorWith({}), disabledDs);
    await expect(disabledGuard.canActivate(ctxFor({ headers: {}, session: { userId: 9 } }))).rejects.toThrow('账号已停用');
  });
});
