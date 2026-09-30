import { describe, expect, it } from 'vitest';
import { ReviewCommentsService } from './review-comments.service';

const REVIEW_ROW = { id: 5, project_id: 1, revision: 30, status: 'reviewing', assignee_ids: [7, 8], created_at: '2026-09-20T00:00:00Z' };
const VERDICTS = [
  { user_id: 8, verdict: 'rejected', created_at: '2026-09-21T02:00:00Z', username: 'rb' },
  { user_id: 7, verdict: 'approved', created_at: '2026-09-21T01:00:00Z', username: 'ra' },
];
/** 表态行形状：review_verdicts LEFT JOIN users 的投影（username 可为 null） */
type VerdictRow = { user_id: number; verdict: 'approved' | 'rejected'; created_at: string; username: string | null };

/**
 * fake ds 按 SQL 片段路由（片段取自服务实际查询原文）。
 * `review_verdicts` 路由模拟库端语义：SQL 带 `ORDER BY v.created_at` 时按 created_at 升序返回，
 * 否则按夹具原样（乱序）返回——这样「服务端 SQL 忘写 ORDER BY」会让用例真红，而不是被 fake 掩盖。
 */
function makeDs(opts?: { assigneeIds?: number[]; verdicts?: VerdictRow[]; aiBatch?: unknown }) {
  const reviewRow = {
    ...REVIEW_ROW,
    assignee_ids: opts?.assigneeIds ?? REVIEW_ROW.assignee_ids,
    ai_state: 'done', ai_engine: 'llm-rag', ai_error: null,
    ai_batch: opts?.aiBatch ?? null,
  };
  const verdicts = opts?.verdicts ?? VERDICTS;
  const queries: string[] = [];
  const exec = async (sql: string): Promise<unknown> => {
    queries.push(sql);
    if (/FROM reviews WHERE id/.test(sql)) return [reviewRow];
    if (/FROM commits WHERE project_id/.test(sql)) return [{ changed_files: ['a.c'], impact: null }];
    if (/FROM review_verdicts v/.test(sql)) {
      return /ORDER BY v\.created_at/.test(sql)
        ? [...verdicts].sort((a, b) => a.created_at.localeCompare(b.created_at))
        : [...verdicts];
    }
    if (/FROM users WHERE id = ANY/.test(sql)) return [{ id: 7, username: 'ra' }, { id: 8, username: 'rb' }];
    if (/FROM review_comments/.test(sql)) return [];
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  return {
    queries,
    ds: {
      query: exec,
      transaction: async <T>(fn: (m: { query: typeof exec }) => Promise<T>) => fn({ query: exec }),
    } as never,
  };
}
const makeSvc = (d: ReturnType<typeof makeDs>) => new ReviewCommentsService(d.ds as never);

describe('detail() 逐人表态（task 1.3）', () => {
  it('verdicts 按 created_at 升序映射（ISO decidedAt + username）', async () => {
    const d = makeDs();
    const view = await makeSvc(d).detail(5);
    expect(view.verdicts).toEqual([
      { userId: 7, username: 'ra', verdict: 'approved', decidedAt: new Date('2026-09-21T01:00:00Z').toISOString() },
      { userId: 8, username: 'rb', verdict: 'rejected', decidedAt: new Date('2026-09-21T02:00:00Z').toISOString() },
    ]);
  });

  it('assignees 按名单 JOIN users（assignee_ids 原序）', async () => {
    const d = makeDs();
    const view = await makeSvc(d).detail(5);
    expect(view.assignees).toEqual([{ id: 7, username: 'ra' }, { id: 8, username: 'rb' }]);
  });

  it('空名单不发 users 查询；无表态时 verdicts/assignees 均 []', async () => {
    const d = makeDs({ assigneeIds: [], verdicts: [] });
    const view = await makeSvc(d).detail(5);
    expect(view.verdicts).toEqual([]);
    expect(view.assignees).toEqual([]);
    expect(d.queries.every((q) => !q.includes('FROM users WHERE id = ANY'))).toBe(true);
  });
});

describe('detail() 批次摘要回传（ai-review-batching）', () => {
  it('ai_batch 为 null（小提交/存量行）→ aiBatch 原样 null，不合成形状', async () => {
    const view = await makeSvc(makeDs()).detail(5);
    expect(view.review.aiBatch).toBeNull();
  });

  it('ai_batch 有摘要 → 原样透传（jsonb 对象直出，不做字段裁剪）', async () => {
    const batch = {
      threshold: 4096, maxBatches: 4, batches: 3, succeeded: 2,
      failed: [{ index: 1, error: 'boom' }], uncovered: ['z/late.c'], oversized: ['big.c'],
    };
    const view = await makeSvc(makeDs({ aiBatch: batch })).detail(5);
    expect(view.review.aiBatch).toEqual(batch);
  });
});
