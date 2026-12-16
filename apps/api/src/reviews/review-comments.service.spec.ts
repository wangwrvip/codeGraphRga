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
function makeDs(opts?: {
  assigneeIds?: number[];
  verdicts?: VerdictRow[];
  aiBatch?: unknown;
  status?: string;
  noCommit?: boolean;
  /** 编辑/删除用例里的评论行（SELECT 前置校验用） */
  comment?: { id: number; review_id: number; author_id: number | null; source: 'human' | 'ai' } | null;
  /** OPT-06：commits.changed_files 的原始值（默认 ['a.c']）与项目 svn_url */
  changedFiles?: string[];
  svnUrl?: string;
}) {
  const reviewRow = {
    ...REVIEW_ROW,
    status: opts?.status ?? REVIEW_ROW.status,
    assignee_ids: opts?.assigneeIds ?? REVIEW_ROW.assignee_ids,
    ai_state: 'done', ai_engine: 'llm-rag', ai_error: null,
    ai_batch: opts?.aiBatch ?? null,
  };
  const verdicts = opts?.verdicts ?? VERDICTS;
  const queries: string[] = [];
  let updatedBody: string | null = null;
  let deleted = false;
  const exec = async (sql: string, params?: unknown[]): Promise<unknown> => {
    queries.push(sql);
    if (/FROM reviews WHERE id/.test(sql)) return [reviewRow];
    if (/SELECT svn_url FROM projects WHERE id/.test(sql)) {
      return [{ svn_url: opts?.svnUrl ?? 'file:///repo/trunk/project' }];
    }
    if (/FROM commits WHERE project_id/.test(sql)) {
      if (opts?.noCommit) return [];
      return [{
        changed_files: opts?.changedFiles ?? ['a.c'], impact: null,
        author: 'alice', commit_date: '2026-09-20T00:00:00Z', message: 'r30 修改',
      }];
    }
    if (/FROM review_verdicts v/.test(sql)) {
      return /ORDER BY v\.created_at/.test(sql)
        ? [...verdicts].sort((a, b) => a.created_at.localeCompare(b.created_at))
        : [...verdicts];
    }
    if (/FROM users WHERE id = ANY/.test(sql)) return [{ id: 7, username: 'ra' }, { id: 8, username: 'rb' }];
    // 编辑/删除专用路由必须排在通用 `FROM review_comments` 之前
    if (/SELECT id, review_id, author_id, source FROM review_comments/.test(sql)) {
      return opts?.comment ? [opts.comment] : [];
    }
    if (/UPDATE review_comments SET body/.test(sql)) {
      updatedBody = String(params?.[1] ?? '');
      return [];
    }
    if (/DELETE FROM review_comments/.test(sql)) {
      deleted = true;
      return [];
    }
    if (/FROM review_comments c/.test(sql)) {
      if (updatedBody === null) return [];
      return [{
        id: 11, path: null, line: null, body: updatedBody, author_id: 7,
        source: 'human', engine: null, created_at: '2026-09-21T01:00:00Z', author_name: 'ra',
      }];
    }
    if (/FROM review_comments/.test(sql)) return [];
    throw new Error(`fake 未路由的 SQL：${sql.slice(0, 60)}`);
  };
  return {
    queries,
    get updatedBody() { return updatedBody; },
    get deleted() { return deleted; },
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

describe('detail() 提交信息（review-detail-ux）', () => {
  it('commits 行存在 → commit 输出 author / ISO 时间 / 提交说明', async () => {
    const view = await makeSvc(makeDs()).detail(5);
    expect(view.commit).toEqual({
      author: 'alice', date: new Date('2026-09-20T00:00:00Z').toISOString(), message: 'r30 修改',
    });
  });

  it('commits 缺行 → commit 为 null，changedFiles/impact 降级为空，不抛 500', async () => {
    const view = await makeSvc(makeDs({ noCommit: true })).detail(5);
    expect(view.commit).toBeNull();
    expect(view.changedFiles).toEqual([]);
    expect(view.impact).toBeNull();
  });

  it('OPT-06：changedFiles 按项目 svn_url 归一为项目相对路径（仓库根锚定 → 项目相对）', async () => {
    const view = await makeSvc(makeDs({
      changedFiles: ['/trunk/NVR_APP/branches/projectMixmultiple/libStore/x.c', 'a.c', '\\trunk\\NVR_APP\\branches\\projectMixmultiple\\web\\y.ts'],
      svnUrl: 'ssh://svn.example.com/trunk/NVR_APP/branches/projectMixmultiple',
    })).detail(5);
    expect(view.changedFiles).toEqual(['libStore/x.c', 'a.c', 'web/y.ts']);
  });
});

describe('updateHuman / deleteHuman（review-detail-ux）', () => {
  const HUMAN = { id: 11, review_id: 5, author_id: 7, source: 'human' as const };

  it('作者本人 + 评审未终态：更新正文并回读', async () => {
    const d = makeDs({ comment: HUMAN });
    const view = await makeSvc(d).updateHuman(5, 11, 7, '  改过的正文  ');
    expect(d.updatedBody).toBe('改过的正文');
    expect(view.body).toBe('改过的正文');
  });

  it('非作者 → 403（管理员也没有越权能力）', async () => {
    const d = makeDs({ comment: HUMAN });
    await expect(makeSvc(d).updateHuman(5, 11, 8, 'x')).rejects.toMatchObject({ status: 403 });
  });

  it('AI 评论（author_id 为 null）→ 403', async () => {
    const d = makeDs({ comment: { id: 11, review_id: 5, author_id: null, source: 'ai' } });
    await expect(makeSvc(d).updateHuman(5, 11, 7, 'x')).rejects.toMatchObject({ status: 403 });
  });

  it('评审已定稿 → 409', async () => {
    const d = makeDs({ comment: HUMAN, status: 'approved' });
    await expect(makeSvc(d).deleteHuman(5, 11, 7)).rejects.toMatchObject({ status: 409 });
  });

  it('评论不属于该评审 → 404', async () => {
    const d = makeDs({ comment: { ...HUMAN, review_id: 99 } });
    await expect(makeSvc(d).deleteHuman(5, 11, 7)).rejects.toMatchObject({ status: 404 });
  });

  it('评论不存在 → 404', async () => {
    const d = makeDs({ comment: null });
    await expect(makeSvc(d).deleteHuman(5, 11, 7)).rejects.toMatchObject({ status: 404 });
  });

  it('作者本人删除：发出 DELETE 且不回读', async () => {
    const d = makeDs({ comment: HUMAN });
    await makeSvc(d).deleteHuman(5, 11, 7);
    expect(d.deleted).toBe(true);
    expect(d.queries.some((q) => /DELETE FROM review_comments/.test(q))).toBe(true);
  });

  it('空正文 → 400（不进入权限判定）', async () => {
    const d = makeDs({ comment: HUMAN });
    await expect(makeSvc(d).updateHuman(5, 11, 7, '   ')).rejects.toMatchObject({ status: 400 });
    expect(d.updatedBody).toBeNull();
  });
});
