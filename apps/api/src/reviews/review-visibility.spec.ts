import { describe, expect, it, vi } from 'vitest';
import { assertReviewVisible, canViewReview, reviewVisibleInListSql, reviewVisibleInProjectSql } from './review-visibility';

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

/** 单读 SQL 回来的那一行（canViewReview 自己算的四个判定列） */
type Row = { project_id: number; delegated: boolean; is_assignee: boolean; is_delegator: boolean };

const plain = (over: Partial<Row> = {}): Row => ({ project_id: 5, delegated: false, is_assignee: false, is_delegator: false, ...over });
const delegated = (over: Partial<Row> = {}): Row => ({ ...plain(), delegated: true, ...over });

/** 单读与 canAccess 的名单查询共用一个 fake ds：按 SQL 文本分流；`access` = 名单是否命中 */
function makeDs(row: Row | null, access = false) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('project_user_access')) return access ? [{ ok: 1 }] : [];
      return row ? [row] : [];
    }),
  };
  return { ds, calls };
}

describe('canViewReview（review-delegation 可见性单读）', () => {
  it('admin 短路：不查库即 true', async () => {
    const { ds, calls } = makeDs(plain());
    expect(await canViewReview(ds as never, { id: 1, role: 'admin' }, 11)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('未转派评审：按项目白名单（与 group-project-access 同一判定）——名单命中 true，未命中 false', async () => {
    const hit = makeDs(plain(), true);
    expect(await canViewReview(hit.ds as never, { id: 7, role: 'user' }, 11)).toBe(true);
    expect(hit.calls.find((c) => c.sql.includes('project_user_access'))).toMatchObject({ params: [5, 7] });
    const miss = makeDs(plain(), false);
    expect(await canViewReview(miss.ds as never, { id: 7, role: 'user' }, 11)).toBe(false);
  });

  it('转派过的评审：当前评审人 / 历任转派人（from 或 to）可见', async () => {
    expect(await canViewReview(makeDs(delegated({ is_assignee: true })).ds as never, { id: 9, role: 'user' }, 11)).toBe(true);
    expect(await canViewReview(makeDs(delegated({ is_delegator: true })).ds as never, { id: 7, role: 'user' }, 11)).toBe(true);
    expect(await canViewReview(makeDs(delegated({ is_assignee: true, is_delegator: true })).ds as never, { id: 3, role: 'user' }, 11)).toBe(true);
  });

  it('转派过的评审：项目白名单不再叠加——同项目但非参与人 false，且根本不去查名单', async () => {
    const { ds, calls } = makeDs(delegated(), true);
    expect(await canViewReview(ds as never, { id: 8, role: 'user' }, 11)).toBe(false);
    expect(calls.some((c) => c.sql.includes('project_user_access'))).toBe(false);
  });

  it('评审行不存在：放行（404 语义留给服务层，可见性层不抢报）', async () => {
    const { ds, calls } = makeDs(null, false);
    expect(await canViewReview(ds as never, { id: 7, role: 'user' }, 11)).toBe(true);
    expect(calls).toHaveLength(1);   // 只查了评审行
  });

  it('单读 SQL 钉子：一次查询同时取 project_id / delegated / is_assignee / is_delegator，参数 [reviewId, viewerId]', async () => {
    const { ds, calls } = makeDs(delegated({ is_assignee: true }));
    await canViewReview(ds as never, { id: 9, role: 'user' }, 11);
    const { sql, params } = calls[0];
    expect(sql).toContain('FROM review_delegations');
    expect(sql).toContain('= ANY(r.assignee_ids)');
    expect(sql).toContain('d.from_user_id = $2 OR d.to_user_id = $2');
    expect(params).toEqual([11, 9]);
  });
});

describe('assertReviewVisible', () => {
  it('不可见 → 404「项目不存在」（与项目守卫同文案，不泄露评审存在性）', async () => {
    const { ds } = makeDs(plain(), false);
    expect(await httpError(assertReviewVisible(ds as never, { id: 7, role: 'user' }, 11)))
      .toEqual({ status: 404, message: '项目不存在' });
    const d2 = makeDs(delegated(), true);
    expect(await httpError(assertReviewVisible(d2.ds as never, { id: 8, role: 'user' }, 11)))
      .toEqual({ status: 404, message: '项目不存在' });
  });

  it('可见 → 放行', async () => {
    const { ds } = makeDs(delegated({ is_assignee: true }));
    await expect(assertReviewVisible(ds as never, { id: 9, role: 'user' }, 11)).resolves.toBeUndefined();
  });
});

/** 列表与历史页把同一条规则拼进批量查询（避免逐行 N+1）：钉住片段形状与参数位 */
describe('可见性 SQL 片段（列表 / 历史页两处批量读面）', () => {
  it('项目内片段：NOT 转派 OR 参与人；参与人 = 当前名单 ∪ 历任转派人；actor 参数位由调用方给', () => {
    const sql = reviewVisibleInProjectSql('r', '$3');
    expect(sql).toMatch(/^\(NOT EXISTS \(SELECT 1 FROM review_delegations d WHERE d\.review_id = r\.id\) OR \(/);
    expect(sql).toContain('$3::int4 = ANY(r.assignee_ids)');
    expect(sql).toContain('d.from_user_id = $3 OR d.to_user_id = $3');
    expect(sql).not.toContain('project_id');
  });

  it('列表片段：(转派 AND 参与人) OR (未转派 AND 项目在可见集)；项目集与 actor 两个参数位各自到位', () => {
    const sql = reviewVisibleInListSql('r', '$2', '$3');
    expect(sql).toMatch(/^\(\(EXISTS \(SELECT 1 FROM review_delegations d WHERE d\.review_id = r\.id\) AND \(/);
    expect(sql).toContain('OR (NOT EXISTS (SELECT 1 FROM review_delegations d WHERE d.review_id = r.id) AND r.project_id = ANY($2::int[])))');
    expect(sql).toContain('$3::int4 = ANY(r.assignee_ids)');
    expect(sql).not.toContain('$1');
  });
});
