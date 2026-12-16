import { describe, expect, it, vi } from 'vitest';
import { ReviewsService } from './reviews.service';
import type { ReviewEntity } from '@kb/db';

const rowOf = (): ReviewEntity =>
  ({ id: 11, status: 'pending', assigneeIds: [7, 8], projectId: 1, revision: 100 }) as unknown as ReviewEntity;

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

/** 事务内 fake mgr（typeorm EntityManager 形态：findOne/insert/update 首参都是 target）：
 *  findOne（行锁读/回读同源）、insert（可注入 23505；按有无 body 区分表态/评论）、
 *  update（记录 patch 并回写 readBack）、query（聚合表态行） */
function makeDs(opts: {
  row?: ReviewEntity | null;           // undefined=默认 pending 行；null=评审不存在
  duplicate?: boolean;                 // insert 抛 23505
  verdicts?: Array<{ user_id: number; verdict: 'approved' | 'rejected' }>; // 聚合查询返回
} = {}) {
  const row = opts.row === undefined ? rowOf() : opts.row;
  let readBack: ReviewEntity | null = row ? ({ ...row } as ReviewEntity) : null;
  const verdictInserts: Array<Record<string, unknown>> = [];
  const patches: Array<Partial<ReviewEntity>> = [];
  const commentInserts: Array<Record<string, unknown>> = [];
  const removeTimeout = vi.fn(async () => undefined);
  const publishResult = vi.fn(async () => undefined);
  const mgr = {
    findOne: vi.fn(async () => (readBack ? { ...readBack } : null)),
    insert: vi.fn(async (_e: unknown, data: Record<string, unknown>) => {
      if ('body' in data) { commentInserts.push(data); return; }
      if (opts.duplicate) {
        throw Object.assign(
          new Error('duplicate key value violates unique constraint "ux_review_verdicts_review_user"'),
          { code: '23505' },
        );
      }
      verdictInserts.push(data);
    }),
    update: vi.fn(async (_e: unknown, _q: unknown, patch: Partial<ReviewEntity>) => {
      patches.push(patch);
      readBack = { ...(readBack as ReviewEntity), ...patch };
    }),
    query: vi.fn(async () => opts.verdicts ?? [{ user_id: 7, verdict: 'approved' }]),
  };
  const ds = { transaction: vi.fn(async (fn: (m: typeof mgr) => Promise<unknown>) => fn(mgr)) };
  return { ds, mgr, verdictInserts, patches, commentInserts, removeTimeout, publishResult };
}

const makeService = (d: ReturnType<typeof makeDs>) =>
  new ReviewsService(d.ds as never, d.removeTimeout as never, d.publishResult as never, {} as never);

describe('ReviewsService.transition（多票共识）', () => {
  it('终态先于 assignee 校验：已 approved 任何人都 409「状态不允许该流转」，无表态落库', async () => {
    const d = makeDs({ row: { ...rowOf(), status: 'approved' } });
    expect(await httpError(makeService(d).transition(11, 7, 'approved')))
      .toEqual({ status: 409, message: '状态不允许该流转' });
    expect(d.verdictInserts).toHaveLength(0);
  });
  it('次序钉子：终态行 + 非指派 actor 也是 409「状态不允许该流转」而非 403（终态校验先于 assignee 校验）', async () => {
    // actor=99 不在 [7,8] 里：若校验次序颠倒，这里会先命中 403 而非 409
    const d = makeDs({ row: { ...rowOf(), status: 'approved' } });
    expect(await httpError(makeService(d).transition(11, 99, 'approved')))
      .toEqual({ status: 409, message: '状态不允许该流转' });
    expect(d.verdictInserts).toHaveLength(0);
  });
  it('非指派 → 403「仅被指派评审人可操作」，无表态落库', async () => {
    const d = makeDs();
    expect(await httpError(makeService(d).transition(11, 99, 'approved')))
      .toEqual({ status: 403, message: '仅被指派评审人可操作' });
    expect(d.verdictInserts).toHaveLength(0);
  });
  it('评审不存在 → 404「评审不存在」', async () => {
    const d = makeDs({ row: null });
    expect(await httpError(makeService(d).transition(11, 7, 'approved')))
      .toEqual({ status: 404, message: '评审不存在' });
  });
  it('唯一约束 23505 → 409「已表态过，不可重复表态」', async () => {
    const d = makeDs({ duplicate: true, verdicts: [{ user_id: 7, verdict: 'approved' }] });
    expect(await httpError(makeService(d).transition(11, 7, 'approved')))
      .toEqual({ status: 409, message: '已表态过，不可重复表态' });
  });
  it('首票：patch 只置 reviewing，不落 decided_*，终态副作用不触发', async () => {
    const d = makeDs({ verdicts: [{ user_id: 7, verdict: 'approved' }] });
    const r = await makeService(d).transition(11, 7, 'approved');
    expect(d.patches[0]).toStrictEqual({ status: 'reviewing' });
    expect(d.removeTimeout).not.toHaveBeenCalled();
    expect(d.publishResult).not.toHaveBeenCalled();
    expect(r.status).toBe('reviewing');
  });
  it('末票（全票）→ approved + decidedBy=表态人 + decidedAt，副作用各恰一次', async () => {
    const d = makeDs({ verdicts: [{ user_id: 7, verdict: 'approved' }, { user_id: 8, verdict: 'approved' }] });
    await makeService(d).transition(11, 8, 'approved');
    expect(d.patches[0]).toMatchObject({ status: 'approved', decidedBy: 8 });
    expect(d.patches[0].decidedAt).toBeInstanceOf(Date);
    expect(d.removeTimeout).toHaveBeenCalledTimes(1);
    expect(d.publishResult).toHaveBeenCalledTimes(1);
  });
  it('行锁读：findOne 带 pessimistic_write 锁参数', async () => {
    const d = makeDs();
    await makeService(d).transition(11, 7, 'approved');
    // EntityManager.findOne 是 (target, options) 形态：断言第 2 参（options）带行锁
    expect(d.mgr.findOne.mock.calls[0][1]).toMatchObject({
      where: { id: 11 },
      lock: { mode: 'pessimistic_write' },
    });
  });
  it('comment：trim 后非空才写 review_comments（source=human）', async () => {
    const d1 = makeDs();
    await makeService(d1).transition(11, 7, 'approved', '  LGTM  ');
    expect(d1.commentInserts).toEqual([{ reviewId: 11, body: 'LGTM', authorId: 7, source: 'human' }]);
    const d2 = makeDs();
    await makeService(d2).transition(11, 7, 'approved', '   ');
    expect(d2.commentInserts).toHaveLength(0);
  });
});

/** list() 走**顶层 ds.query**（COUNT 与明细两连发），与 transition 的事务型 fake 不同形：
 *  按 SQL 文本分流返回；本组用例钉排序口径与分页参数位。 */
function makeListDs(rows: Record<string, unknown>[] = [], total = 0) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return sql.includes('count(*)') ? [{ total }] : rows;
    }),
  };
  return { ds, calls };
}

const makeListService = (d: ReturnType<typeof makeListDs>) =>
  new ReviewsService(d.ds as never, vi.fn() as never, vi.fn() as never, {} as never);

/** rerunAi() 同走**顶层 ds.query**（存在性/开关检查 + 重置两连发，按 SQL 文本分流）；
 *  aiQueue 是第 4 个构造注入，直接给可断言的 fake。 */
function makeRerunDs(opts: { exists?: boolean; enabled?: boolean } = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const exists = opts.exists ?? true;
  const enabled = opts.enabled ?? true;
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return sql.includes('JOIN projects') ? (exists ? [{ id: 11, ai_review_enabled: enabled }] : []) : [];
    }),
  };
  const enqueueRerun = vi.fn(async () => 'job-ai-1');
  return { ds, calls, enqueueRerun };
}

describe('ReviewsService.rerunAi（重置口径）', () => {
  it('重置 SQL 连 ai_batch 一起清 NULL（含次序：ai_error 后紧跟 ai_batch），重跑从 NULL 开始', async () => {
    const { ds, calls, enqueueRerun } = makeRerunDs();
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, { enqueueRerun } as never);
    const r = await svc.rerunAi(11, 'llm-rag');
    const reset = calls.find((c) => c.sql.includes('UPDATE reviews SET'));
    expect(reset).toBeDefined();
    expect(reset!.sql).toContain("ai_state='pending'");
    expect(reset!.sql).toMatch(/ai_error=NULL,\s*ai_batch=NULL/);
    expect(reset!.params).toEqual([11, 'llm-rag']);
    expect(enqueueRerun).toHaveBeenCalledWith(11, 'llm-rag');
    expect(r).toEqual({ queued: true, jobId: 'job-ai-1' });
  });

  it('OPT-11：项目未开启 AI 初审 → 400「项目未开启 AI 初审」，不重置状态、不入队', async () => {
    const { ds, calls, enqueueRerun } = makeRerunDs({ enabled: false });
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, { enqueueRerun } as never);
    expect(await httpError(svc.rerunAi(11, 'llm-rag'))).toEqual({ status: 400, message: '项目未开启 AI 初审' });
    expect(calls.some((c) => c.sql.includes('UPDATE reviews SET'))).toBe(false);
    expect(enqueueRerun).not.toHaveBeenCalled();
  });

  it('评审不存在 → 404，不重置状态、不入队', async () => {
    const { ds, calls, enqueueRerun } = makeRerunDs({ exists: false });
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, { enqueueRerun } as never);
    expect(await httpError(svc.rerunAi(11, 'llm-rag'))).toEqual({ status: 404, message: '评审不存在' });
    expect(calls.some((c) => c.sql.includes('UPDATE reviews SET'))).toBe(false);
    expect(enqueueRerun).not.toHaveBeenCalled();
  });
});

describe('ReviewsService.list（排序口径）', () => {
  it('明细查询 ORDER BY created_at DESC, id DESC（最新在前 + id 稳定并列序），不再是 revision DESC', async () => {
    const { ds, calls } = makeListDs();
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, {} as never);
    await svc.list({ actorId: 1 });
    const detail = calls.find((c) => c.sql.includes('ORDER BY'));
    expect(detail).toBeDefined();
    expect(detail!.sql).toContain('ORDER BY r.created_at DESC, r.id DESC');
    expect(detail!.sql).not.toContain('r.revision DESC');
  });

  it('排序变更不波及分页：LIMIT/OFFSET 仍是尾参（第 2 页 offset=pageSize）', async () => {
    const { ds, calls } = makeListDs([], 41);
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, {} as never);
    const page = await svc.list({ actorId: 1, page: 2, pageSize: 20 });
    const detail = calls.find((c) => c.sql.includes('ORDER BY'))!;
    expect(detail.params).toEqual([20, 20]);
    expect(page.total).toBe(41);
  });

  it('items 按 SQL 返回序原样透出（服务层不重排），createdAt 转 ISO', async () => {
    // 跨项目混排：高 revision(300) 但创建更早的 A 项目行排在后——顺序只由 SQL 决定
    const rows = [
      { id: 12, project_id: 2, revision: 5, status: 'pending', assignee_ids: [7], ai_state: 'none',
        created_at: '2026-09-28T10:00:00Z', project_name: 'B', author: 'u2' },
      { id: 11, project_id: 1, revision: 300, status: 'reviewing', assignee_ids: [8], ai_state: 'none',
        created_at: '2026-09-27T09:00:00Z', project_name: 'A', author: 'u1' },
    ];
    const { ds } = makeListDs(rows, 2);
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, {} as never);
    const page = await svc.list({ actorId: 1 });
    expect(page.items.map((i) => i.id)).toEqual([12, 11]);
    expect(page.items[0].createdAt).toBe('2026-09-28T10:00:00.000Z');
  });
});

/** 可见性用例的 fake：visibleProjectIds 的名单查询按 SQL 文本单独回答，其余沿用 makeListDs 的分流 */
function makeVisibleDs(visibleProjects: number[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('SELECT project_id FROM project_user_access')) {
        return visibleProjects.map((project_id) => ({ project_id }));
      }
      return sql.includes('count(*)') ? [{ total: 0 }] : [];
    }),
  };
  return { ds, calls };
}

describe('ReviewsService.list（可见性 · review-delegation）', () => {
  it('user：COUNT 与明细共用同一份 WHERE——可见项目集 $1 + actorId $2 进转派可见性片段，LIMIT/OFFSET 顺延为 $3/$4', async () => {
    const { ds, calls } = makeVisibleDs([1, 2]);
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, {} as never);
    await svc.list({ actorId: 7, viewer: { id: 7, role: 'user' } });
    expect(calls[0]).toMatchObject({ sql: expect.stringContaining('project_user_access'), params: [7] });
    const sqls = calls.filter((c) => c.sql.includes('FROM reviews r')).map((c) => c.sql);
    expect(sqls).toHaveLength(2);
    for (const sql of sqls) {
      // 未转派按可见项目集（现状）；转派过的按参与关系（review_delegations 片段）——两组同一 WHERE
      expect(sql).toContain('review_delegations');
      expect(sql).toContain('r.project_id = ANY($1::int[])');
      expect(sql).toContain('$2::int4 = ANY(r.assignee_ids)');
    }
    // 名单查询（visibleProjectIds）也带 ORDER BY project_id，所以按明细的排序列找
    const detail = calls.find((c) => c.sql.includes('ORDER BY r.created_at'))!;
    expect(detail.params).toEqual([[1, 2], 7, 20, 0]);
  });

  it('参数位随 projectId 过滤顺延：projectId $1 → 可见集 $2 → actorId $3 → status $4', async () => {
    const { ds, calls } = makeVisibleDs([1]);
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, {} as never);
    await svc.list({ actorId: 7, projectId: 1, status: 'pending', viewer: { id: 7, role: 'user' } });
    const detail = calls.find((c) => c.sql.includes('ORDER BY r.created_at'))!;
    expect(detail.params).toEqual([1, [1], 7, 'pending', 20, 0]);
    expect(detail.sql).toContain('r.project_id = ANY($2::int[])');
    expect(detail.sql).toContain('$3::int4 = ANY(r.assignee_ids)');
  });

  it('admin（viewer.role=admin）与未给 viewer：不拼转派片段、不查名单（全量可见）', async () => {
    for (const input of [{ actorId: 1, viewer: { id: 1, role: 'admin' as const } }, { actorId: 1 }]) {
      const { ds, calls } = makeVisibleDs([1]);
      const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, {} as never);
      await svc.list(input);
      expect(calls.some((c) => c.sql.includes('project_user_access'))).toBe(false);
      expect(calls.filter((c) => c.sql.includes('FROM reviews r')).every((c) => !c.sql.includes('review_delegations'))).toBe(true);
    }
  });

  it('可见项目集为空仍查库：空集参数让未转派评审自然落空，只剩参与人身份命中的转派评审（被转派人事后被移出白名单也能在列表找到）', async () => {
    const { ds, calls } = makeVisibleDs([]);
    const svc = new ReviewsService(ds as never, vi.fn() as never, vi.fn() as never, {} as never);
    await svc.list({ actorId: 7, viewer: { id: 7, role: 'user' } });
    expect(calls).toHaveLength(3);   // 名单 + COUNT + 明细：没有「空集直接空页」的短路
    const detail = calls.find((c) => c.sql.includes('ORDER BY r.created_at'))!;
    expect(detail.params[0]).toEqual([]);
    expect(detail.sql).toContain('review_delegations');
    expect(detail.sql).toContain('$2::int4 = ANY(r.assignee_ids)');
  });
});
