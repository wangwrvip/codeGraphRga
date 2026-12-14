import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import type { Queue } from 'bullmq';
import type { NotifyJobData } from '@kb/shared';
import type { ReviewEntity } from '@kb/db';
import { createReviewResultNotifier } from './review-result';

/**
 * 送达分流的三分支单测（review-result-email-report）：
 * 未配 domain 走现状平台账号映射；配了 domain 投 email 报告载荷（不查 users）；
 * 推导不出邮箱落 admin 兜底 + 审计。DB 与队列全部替身——真实 app 面由
 * `test/review-routes.int.spec.ts` 的「评审结果回流」节覆盖（未设 env 即现状路径）。
 *
 * review-result-email-reject-only 起，默认夹具状态改为 rejected（只有驳回才回流），
 * 另设 approved 的「完全静默」用例覆盖两条路径。
 */

const baseReview = (over: Partial<ReviewEntity> = {}): ReviewEntity =>
  ({
    id: 12,
    projectId: 7,
    revision: 4156,
    status: 'rejected',
    assigneeIds: [2, 3],
    createdAt: new Date('2026-09-29T02:00:00Z'),
    decidedAt: new Date('2026-09-29T03:30:00Z'),
    aiState: 'done',
    aiEngine: 'llm-rag',
    aiError: null,
    ...over,
  }) as ReviewEntity;

interface Tables {
  projects?: Array<Record<string, unknown>>;
  commits?: Array<Record<string, unknown>>;
  usersByUsername?: Array<Record<string, unknown>>;
  usersById?: Array<Record<string, unknown>>;
}

/** SQL 特征串 → 预置行（首个命中返回）；INSERT/UPDATE 类必须排在含同名表的 SELECT 前 */
function fakeDs(t: Tables = {}) {
  const routes: Array<[string, Array<Record<string, unknown>>]> = [
    ['INSERT INTO sync_events', []],
    ['INSERT INTO notifications', []],
    ['UPDATE reviews SET share_token_hash', []],
    ['FROM projects', t.projects ?? [{ name: 'fgv100', svn_url: 'https://svn.example.com/fgv100' }]],
    ['FROM commits', t.commits ?? []],
    ['WHERE username=$1', t.usersByUsername ?? []],
    ['id = ANY', t.usersById ?? []],
  ];
  return {
    query: vi.fn(async (sql: string) => {
      for (const [needle, rows] of routes) if (sql.includes(needle)) return rows;
      throw new Error(`fakeDs 未路由的 SQL：${sql}`);
    }),
  } as unknown as DataSource;
}

function fakeQueue() {
  const jobs: NotifyJobData[] = [];
  const queue = {
    add: vi.fn(async (_name: string, data: NotifyJobData) => {
      jobs.push(data);
    }),
  } as unknown as Queue<NotifyJobData>;
  return { queue, jobs };
}

const sqlOf = (ds: DataSource) => (ds.query as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));

describe('createReviewResultNotifier 送达分流', () => {
  it('approved（平台账号路径）：完全静默——不查库、不投队列、不写站内信/审计', async () => {
    const ds = fakeDs({ commits: [{ author: 'wushichuan', changed_files: [] }], usersByUsername: [{ id: 9 }] });
    const { queue, jobs } = fakeQueue();
    await createReviewResultNotifier(ds, queue)(baseReview({ status: 'approved' }));

    expect(jobs).toHaveLength(0);
    expect(sqlOf(ds)).toHaveLength(0);
  });

  it('approved（规则邮箱路径）：不生成分享 token、不投 email、不落任何库', async () => {
    const ds = fakeDs({ commits: [{ author: 'wangwenrong260601', changed_files: ['a.c'] }] });
    const { queue, jobs } = fakeQueue();
    await createReviewResultNotifier(ds, queue, {
      authorEmailDomain: 'four-faith.com',
      webBaseUrl: 'https://kb.example.com',
    })(baseReview({ status: 'approved' }));

    expect(jobs).toHaveLength(0);
    const sqls = sqlOf(ds);
    expect(sqls.some((s) => s.includes('UPDATE reviews SET share_token_hash'))).toBe(false);
    expect(sqls.some((s) => s.includes('INSERT INTO'))).toBe(false);
  });

  it('未配 domain（现状）：与 users.username 精确匹配 → 投 direct 载荷，不碰报告面', async () => {
    const ds = fakeDs({ commits: [{ author: 'wushichuan', changed_files: ['a.c'] }], usersByUsername: [{ id: 9 }] });
    const { queue, jobs } = fakeQueue();
    await createReviewResultNotifier(ds, queue)(baseReview());

    expect(jobs).toHaveLength(1);
    expect(jobs[0].batchId).toBe('review-done:12');
    expect(jobs[0].direct).toMatchObject({ userIds: [9], link: '/reviews/12', level: 'info' });
    expect(jobs[0].email).toBeUndefined();
    expect(sqlOf(ds).some((s) => s.includes('review_comments'))).toBe(false);
  });

  it('未配 domain 且映射不到 → admin 兜底 + 审计 author-unmapped（现状行为不动）', async () => {
    const ds = fakeDs({ commits: [{ author: 'ghost-user', changed_files: [] }], usersByUsername: [] });
    const { queue, jobs } = fakeQueue();
    await createReviewResultNotifier(ds, queue)(baseReview());

    expect(jobs).toHaveLength(0);
    const sqls = sqlOf(ds);
    expect(sqls.some((s) => s.includes('INSERT INTO notifications'))).toBe(true);
    expect(sqls.some((s) => s.includes('INSERT INTO sync_events'))).toBe(true);
  });

  it('配 domain：不查 users 匹配，生成分享 token 并投 email 载荷（六行正文）', async () => {
    const ds = fakeDs({
      commits: [{ author: 'wangwenrong260601', changed_files: ['a.c', 'b.c'] }],
      usersById: [{ username: 'ra' }, { username: 'rb' }],
    });
    const { queue, jobs } = fakeQueue();
    await createReviewResultNotifier(ds, queue, { authorEmailDomain: 'four-faith.com', webBaseUrl: 'https://kb.example.com' })(
      baseReview(),
    );

    // 只发规则邮箱：不与平台账号比对的查询一次都不发；评论/表态明细也不再查询
    const sqls = sqlOf(ds);
    expect(sqls.some((s) => s.includes('WHERE username=$1'))).toBe(false);
    expect(sqls.some((s) => s.includes('review_comments'))).toBe(false);
    expect(sqls.some((s) => s.includes('review_verdicts'))).toBe(false);
    // token 落库（UPDATE reviews），明文只进载荷
    expect(sqls.some((s) => s.includes('UPDATE reviews SET share_token_hash'))).toBe(true);

    expect(jobs).toHaveLength(1);
    expect(jobs[0].batchId).toBe('review-report:12');
    expect(jobs[0].direct).toBeUndefined();
    expect(jobs[0].email!.address).toBe('wangwenrong@four-faith.com');
    expect(jobs[0].email!.url).toMatch(/^https:\/\/kb\.example\.com\/reviews\/12\?token=kbr_[A-Za-z0-9_-]{43}$/);
    expect(jobs[0].email!.title).toBe('代码 Review 报告：项目「fgv100」r4156 需修改后通过');
    const body = jobs[0].email!.body;
    expect(body).toBe([
      '评审编号：#12（r4156）',
      '仓库：项目「fgv100」（https://svn.example.com/fgv100）',
      '变更范围：1 个提交 / 2 个变更文件',
      '审查人：ra、rb、AI 初审（llm-rag）',
      '审查时间：2026-09-29T02:00:00.000Z → 2026-09-29T03:30:00.000Z',
      '审查结论：需修改后通过',
    ].join('\n'));
    expect(body).not.toContain('【AI 审查意见】');
    expect(body).not.toContain('【人工审查意见】');
    expect(body).not.toContain('【风险与阻塞项】');
    // 成功路径不写任何兜底（站内信/审计都是失败面的事）
    expect(sqls.some((s) => s.includes('INSERT INTO'))).toBe(false);
  });

  it('配 domain 但未配 webBaseUrl → 不生成 token、不落库，邮件载荷无 url', async () => {
    const ds = fakeDs({
      commits: [{ author: 'wangwenrong260601', changed_files: ['a.c'] }],
      usersById: [{ username: 'ra' }],
    });
    const { queue, jobs } = fakeQueue();
    await createReviewResultNotifier(ds, queue, { authorEmailDomain: 'four-faith.com' })(baseReview());

    expect(jobs).toHaveLength(1);
    expect(jobs[0].email!.url).toBeUndefined();
    expect(sqlOf(ds).some((s) => s.includes('UPDATE reviews SET share_token_hash'))).toBe(false);
  });

  it('配 domain 且 author 剥数字后为空 → 不投 job，admin 兜底 + 审计 author-email-empty', async () => {
    const ds = fakeDs({ commits: [{ author: '260601', changed_files: [] }] });
    const { queue, jobs } = fakeQueue();
    await createReviewResultNotifier(ds, queue, { authorEmailDomain: 'four-faith.com' })(baseReview());

    expect(jobs).toHaveLength(0);
    const sqls = sqlOf(ds);
    expect(sqls.some((s) => s.includes('INSERT INTO notifications'))).toBe(true);
    const auditCall = sqls.find((s) => s.includes('INSERT INTO sync_events'));
    expect(auditCall).toBeDefined();
    // 审计 detail 落原因与 author（事后可追），且不含任何凭据材料
    const detail = (ds.query as unknown as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => String(c[0]).includes('INSERT INTO sync_events'))?.[1]?.[1] as string;
    expect(JSON.parse(detail)).toMatchObject({ reason: 'author-email-empty', author: '260601' });
  });

  it('配 domain 但 commits 行缺失（author 空）→ 同款兜底，不炸终态流转', async () => {
    const ds = fakeDs({ commits: [] });
    const { queue, jobs } = fakeQueue();
    await expect(
      createReviewResultNotifier(ds, queue, { authorEmailDomain: 'four-faith.com' })(baseReview()),
    ).resolves.toBeUndefined();
    expect(jobs).toHaveLength(0);
    expect(sqlOf(ds).some((s) => s.includes('INSERT INTO notifications'))).toBe(true);
  });
});
