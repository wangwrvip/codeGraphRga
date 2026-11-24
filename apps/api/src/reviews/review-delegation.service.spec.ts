import { describe, expect, it, vi } from 'vitest';
import type { ReviewEntity } from '@kb/db';
import type { UserRole } from '@kb/shared';
import {
  NOOP_DELEGATION_NOTIFIER, ReviewDelegationService, createReviewDelegationNotifier,
} from './review-delegation.service';

/** HttpException 断言 helper（仓内先例：getStatus() + message） */
async function httpError(p: Promise<unknown>): Promise<{ status: number; message: string }> {
  try {
    await p;
    throw new Error('should have thrown');
  } catch (e) {
    if (typeof (e as { getStatus?: unknown }).getStatus !== 'function') throw e;
    return {
      status: (e as { getStatus: () => number }).getStatus(),
      message: (e as { message: string }).message,
    };
  }
}

const rowOf = (over: Partial<ReviewEntity> = {}): ReviewEntity =>
  ({ id: 11, status: 'pending', assigneeIds: [7], projectId: 1, revision: 100, ...over } as unknown as ReviewEntity);

type Target = { id: number; role: UserRole; disabled: boolean };
const USER9: Target = { id: 9, role: 'user', disabled: false };

/**
 * 事务 fake：mgr（findOne / update / query）与顶层 ds.query **共用同一个按 SQL 文本分流的 run**——
 * `canAccess` 走的是 `this.ds`（顶层），而 review_verdicts / users / INSERT 走的是事务内 mgr，
 * 两条路径都要被同一份夹具回答。未覆盖的 SQL 直接抛错：新加一条查询而不更新夹具会在这里变红。
 */
function makeDs(opts: {
  row?: ReviewEntity | null;          // undefined=默认 pending [7]；null=评审不存在
  verdicts?: unknown[];               // review_verdicts 行（非空 = 已表态）
  target?: Target | null;             // 目标用户行；null=目标不存在
  access?: boolean;                   // 目标在 project_user_access 里（默认 true）
  project?: { name: string } | null;  // 项目行（通知用）；null=项目不存在
} = {}) {
  const row = opts.row === undefined ? rowOf() : opts.row;
  let readBack: ReviewEntity | null = row ? { ...row } : null;
  const target = opts.target === undefined ? USER9 : opts.target;
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const patches: Array<Partial<ReviewEntity>> = [];
  const delegations: unknown[][] = [];
  const run = async (sql: string, params: unknown[] = []): Promise<unknown[]> => {
    calls.push({ sql, params });
    if (sql.includes('INSERT INTO review_delegations')) { delegations.push(params); return []; }
    if (sql.includes('FROM review_verdicts')) return opts.verdicts ?? [];
    if (sql.includes('FROM users u')) return [{ id: 9, username: 'u9' }, { id: 1, username: 'root' }];
    if (sql.includes('FROM users WHERE id')) return target ? [target] : [];
    if (sql.includes('project_user_access')) return opts.access === false ? [] : [{ ok: 1 }];
    if (sql.includes('FROM projects')) return opts.project === null ? [] : [{ name: '项目X' }];
    if (sql.includes('FROM reviews WHERE id')) {
      return row ? [{ project_id: row.projectId, assignee_ids: row.assigneeIds, status: row.status }] : [];
    }
    throw new Error(`fake ds 未覆盖的 SQL：${sql}`);
  };
  const mgr = {
    findOne: vi.fn(async () => (readBack ? { ...readBack } : null)),
    update: vi.fn(async (_e: unknown, _q: unknown, patch: Partial<ReviewEntity>) => {
      patches.push(patch);
      readBack = { ...(readBack as ReviewEntity), ...patch };
    }),
    query: vi.fn(run),
  };
  const ds = {
    transaction: vi.fn(async (fn: (m: typeof mgr) => Promise<unknown>) => fn(mgr)),
    query: vi.fn(run),
  };
  const notify = vi.fn(async () => undefined);
  const svc = new ReviewDelegationService(ds as never, notify);
  return { ds, svc, notify, calls, patches, delegations, mgr };
}

/** 被拒绝的转派必须「零写入」：名单不动、无记录、无通知 */
function expectNoWrite(d: ReturnType<typeof makeDs>): void {
  expect(d.mgr.update).not.toHaveBeenCalled();
  expect(d.delegations).toHaveLength(0);
  expect(d.notify).not.toHaveBeenCalled();
}

describe('ReviewDelegationService.delegate（权限与次序矩阵）', () => {
  it('评审不存在 → 404「评审不存在」', async () => {
    const d = makeDs({ row: null });
    expect(await httpError(d.svc.delegate(11, 7, 9))).toEqual({ status: 404, message: '评审不存在' });
    expectNoWrite(d);
  });

  it('终态先于名单校验：approved 对指派人与非指派人都只报 409「状态不允许该流转」', async () => {
    // 非指派 actor=99：若次序颠倒会先命中 403
    for (const actor of [7, 99]) {
      const d = makeDs({ row: rowOf({ status: 'approved' }) });
      expect(await httpError(d.svc.delegate(11, actor, 9))).toEqual({ status: 409, message: '状态不允许该流转' });
      expectNoWrite(d);
    }
    const rejected = makeDs({ row: rowOf({ status: 'rejected' }) });
    expect((await httpError(rejected.svc.delegate(11, 7, 9))).status).toBe(409);
  });

  it('非当前评审人 → 403「仅被指派评审人可操作」；服务层不读角色，admin 不在名单同样 403', async () => {
    const d = makeDs({ row: rowOf({ assigneeIds: [8] }) });
    expect(await httpError(d.svc.delegate(11, 99, 9))).toEqual({ status: 403, message: '仅被指派评审人可操作' });
    expectNoWrite(d);
    // 转派只收 actorId：接口上不存在「以 admin 身份转派」的表达能力
    expect(ReviewDelegationService.prototype.delegate.length).toBe(3);
  });

  it('已表态 → 409「已表态过，不可转派」', async () => {
    const d = makeDs({ row: rowOf({ assigneeIds: [7, 8], status: 'reviewing' }), verdicts: [{ user_id: 7 }] });
    expect(await httpError(d.svc.delegate(11, 7, 9))).toEqual({ status: 409, message: '已表态过，不可转派' });
    expectNoWrite(d);
    // 只看 actor 自己那一票：同评审他人已表态不影响
    expect(d.calls.find((c) => c.sql.includes('FROM review_verdicts'))).toMatchObject({ params: [11, 7] });
  });

  it('目标非法全部 400，次序固定：自己 → 已在名单 → 不存在 → 停用 → customizer → 无项目权限', async () => {
    const base = { row: rowOf({ assigneeIds: [7, 8] }) };
    const self = makeDs(base);
    expect(await httpError(self.svc.delegate(11, 7, 7))).toEqual({ status: 400, message: '不能转派给自己' });
    expectNoWrite(self);

    const listed = makeDs(base);
    expect(await httpError(listed.svc.delegate(11, 7, 8))).toEqual({ status: 400, message: '该用户已是当前评审人' });
    expectNoWrite(listed);

    const missing = makeDs({ ...base, target: null });
    expect(await httpError(missing.svc.delegate(11, 7, 9))).toEqual({ status: 400, message: '目标用户不存在' });
    expectNoWrite(missing);

    const disabled = makeDs({ ...base, target: { id: 9, role: 'user', disabled: true } });
    expect(await httpError(disabled.svc.delegate(11, 7, 9))).toEqual({ status: 400, message: '目标用户已停用' });
    expectNoWrite(disabled);

    const customizer = makeDs({ ...base, target: { id: 9, role: 'customizer', disabled: false } });
    expect(await httpError(customizer.svc.delegate(11, 7, 9))).toEqual({ status: 400, message: '该用户不可作为转派目标' });
    expectNoWrite(customizer);

    const noAccess = makeDs({ ...base, access: false });
    expect(await httpError(noAccess.svc.delegate(11, 7, 9))).toEqual({ status: 400, message: '目标用户无该项目访问权限' });
    expectNoWrite(noAccess);
    // 权限判定与项目白名单同源：canAccess(ds, {id: 目标, role}, projectId)
    expect(noAccess.calls.find((c) => c.sql.includes('project_user_access'))).toMatchObject({ params: [1, 9] });
  });

  it('已停用的目标即使在名单里也在「停用」处被拦，不会被当成合法候选', async () => {
    const d = makeDs({ target: { id: 9, role: 'user', disabled: true }, access: true });
    expect((await httpError(d.svc.delegate(11, 7, 9))).message).toBe('目标用户已停用');
  });
});

describe('ReviewDelegationService.delegate（成功路径）', () => {
  it('单人评审 [7] → [9]：update 只改 assigneeIds，记录 (11, 7, 9)，返回回读后的新名单', async () => {
    const d = makeDs();
    const r = await d.svc.delegate(11, 7, 9);
    expect(d.patches).toStrictEqual([{ assigneeIds: [9] }]);
    expect(d.delegations).toEqual([[11, 7, 9]]);
    expect(r.assigneeIds).toEqual([9]);
    expect(d.ds.transaction).toHaveBeenCalledTimes(1);
  });

  it('多评审人原位替换 [7, 8] → [9, 8]：其他评审人的位置与表决权不动', async () => {
    const d = makeDs({ row: rowOf({ assigneeIds: [7, 8] }) });
    const r = await d.svc.delegate(11, 7, 9);
    expect(d.patches).toStrictEqual([{ assigneeIds: [9, 8] }]);
    expect(r.assigneeIds).toEqual([9, 8]);
    expect(r.status).toBe('pending');   // 不碰 status
  });

  it('目标为 admin：不查项目白名单（canAccess 短路）', async () => {
    const d = makeDs({ target: { id: 1, role: 'admin', disabled: false }, access: false });
    await d.svc.delegate(11, 7, 1);
    expect(d.patches[0]).toStrictEqual({ assigneeIds: [1] });
    expect(d.calls.some((c) => c.sql.includes('project_user_access'))).toBe(false);
  });

  it('行锁读（pessimistic_write）；通知在事务之后、恰一次、带项目名与收件人', async () => {
    const d = makeDs();
    await d.svc.delegate(11, 7, 9);
    expect(d.mgr.findOne.mock.calls[0][1]).toMatchObject({ where: { id: 11 }, lock: { mode: 'pessimistic_write' } });
    expect(d.notify).toHaveBeenCalledTimes(1);
    expect(d.notify.mock.calls[0][0]).toEqual({
      reviewId: 11, projectId: 1, revision: 100, projectName: '项目X', fromUserId: 7, toUserId: 9,
    });
  });

  it('通知器抛错 → 转派仍成立（只告警，不回滚已写入的名单与记录）', async () => {
    const d = makeDs();
    d.notify.mockRejectedValue(new Error('redis down'));
    await expect(d.svc.delegate(11, 7, 9)).resolves.toMatchObject({ assigneeIds: [9] });
    expect(d.delegations).toHaveLength(1);
  });

  it('项目行缺失 → 不通知，转派照常成立', async () => {
    const d = makeDs({ project: null });
    await d.svc.delegate(11, 7, 9);
    expect(d.notify).not.toHaveBeenCalled();
  });
});

describe('ReviewDelegationService.candidates', () => {
  it('评审不存在 404 / 终态 409 / 非当前评审人 403（与 delegate 同口径同次序）', async () => {
    expect(await httpError(makeDs({ row: null }).svc.candidates(11, 7))).toEqual({ status: 404, message: '评审不存在' });
    expect(await httpError(makeDs({ row: rowOf({ status: 'approved' }) }).svc.candidates(11, 99)))
      .toEqual({ status: 409, message: '状态不允许该流转' });
    expect(await httpError(makeDs({ row: rowOf({ assigneeIds: [8] }) }).svc.candidates(11, 7)))
      .toEqual({ status: 403, message: '仅被指派评审人可操作' });
  });

  it('候选 SQL：过滤停用 / customizer / 自己 / 当前名单，且须可访问项目（admin 直通）；参数 [actor, 名单, 关键字, projectId]', async () => {
    const d = makeDs({ row: rowOf({ assigneeIds: [7, 8] }) });
    const rows = await d.svc.candidates(11, 7, 'kw');
    expect(rows).toEqual([{ id: 9, username: 'u9' }, { id: 1, username: 'root' }]);
    const c = d.calls.find((x) => x.sql.includes('FROM users u'))!;
    expect(c.sql).toContain('u.disabled = false');
    expect(c.sql).toContain("u.role <> 'customizer'");
    expect(c.sql).toContain('u.id <> $1');
    expect(c.sql).toContain('NOT (u.id = ANY($2::int[]))');
    expect(c.sql).toContain("ILIKE '%' || $3 || '%'");
    expect(c.sql).toContain("u.role = 'admin' OR EXISTS");
    expect(c.sql).toContain('project_user_access p WHERE p.project_id = $4');
    expect(c.sql).toContain('LIMIT 50');
    expect(c.params).toEqual([7, [7, 8], 'kw', 1]);
  });

  it('关键字 trim；未给 q 视为空串（空串 = 不按关键字过滤）', async () => {
    const a = makeDs();
    await a.svc.candidates(11, 7, '  bob  ');
    expect(a.calls.find((x) => x.sql.includes('FROM users u'))!.params[2]).toBe('bob');
    const b = makeDs();
    await b.svc.candidates(11, 7);
    expect(b.calls.find((x) => x.sql.includes('FROM users u'))!.params[2]).toBe('');
  });
});

describe('createReviewDelegationNotifier', () => {
  it('投 direct 通知给被转派人：标题「指派评审：<项目> r<rev>」、链接 /reviews/:id、batchId 含评审与收件人', async () => {
    const add = vi.fn(async () => undefined);
    const notify = createReviewDelegationNotifier({ add } as never);
    await notify({ reviewId: 11, projectId: 1, revision: 100, projectName: '项目X', fromUserId: 7, toUserId: 9 });
    expect(add).toHaveBeenCalledTimes(1);
    const [name, data, opts] = add.mock.calls[0];
    expect(name).toBe('notify');
    expect(data).toMatchObject({
      projectId: 1, revisions: [100], batchId: 'review-delegate:11:9',
      direct: { userIds: [9], title: '指派评审：项目X r100', link: '/reviews/11', level: 'info' },
    });
    expect(data.direct.body).toContain('已转派给你评审');
    expect(opts).toEqual({ removeOnComplete: true });
  });

  it('默认实现是 no-op（无队列时不抛）', async () => {
    await expect(Promise.resolve(NOOP_DELEGATION_NOTIFIER({ reviewId: 1, projectId: 1, revision: 1, projectName: 'x', fromUserId: 1, toUserId: 2 })))
      .resolves.toBeUndefined();
  });
});
