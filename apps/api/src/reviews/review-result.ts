import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import {
  deriveAuthorEmail,
  logWarn,
  parseAiCommentBody,
  renderReviewReport,
  writeInboxToAdmins,
  type NotifyJobData,
  type ReviewReportComment,
  type ReviewReportInput,
} from '@kb/shared';
import type { ReviewEntity } from '@kb/db';

/**
 * 评审到达终态后的**结果回流**（design §4.5）。
 *
 * 为什么是「投队列」而不是「api 直接推」：渠道推送需要渠道凭据的**解密**能力，而设计 §3.2
 * 把解密收口在 worker（主密钥只允许 api 加密 / worker 解密）。于是 api 只负责回答
 * 「通知谁、说什么」，把 `NotifyJobData.direct` 投进 `QUEUE_NOTIFY`，站内信写入与渠道推送
 * 全在 worker 的 `notifyUsers` 收口——api 侧不建任何渠道实现，也不碰密文。
 *
 * review-result-email-report 追加**第二条投递形态** `NotifyJobData.email`（任意地址直发）：
 * 配置 `KB_SVN_AUTHOR_EMAIL_DOMAIN` 时收件人改为规则推导邮箱（svn author 剥尾部数字 + 域名），
 * 报告的渲染在 `@kb/shared` 的 `renderReviewReport`（纯函数），api 侧仍只做「查库汇总 + 投队列」。
 */
export type ReviewResultNotifier = (review: ReviewEntity) => void | Promise<void>;

/** 注入令牌：ReviewsModule 用真实实现（持 QUEUE_NOTIFY 的 Queue）绑定 */
export const REVIEW_RESULT_NOTIFIER = 'REVIEW_RESULT_NOTIFIER';

/** 默认实现：没有队列时结果回流静默跳过（与 REVIEW_TIMEOUT_REMOVER 的默认值同款） */
export const NOOP_RESULT_NOTIFIER: ReviewResultNotifier = () => undefined;

/** 规则邮箱直发的注入配置（module 工厂从进程环境读一次定格，终态流转时不重复读 env） */
export interface ReviewResultNotifierOpts {
  /** `KB_SVN_AUTHOR_EMAIL_DOMAIN`：非空启用规则邮箱直发；缺省 = 现状平台账号映射 */
  authorEmailDomain?: string;
  /** 报告「查看详情」绝对链接的基座（`KB_WEB_BASE_URL`，未配则报告不带链接行） */
  webBaseUrl?: string;
}

/** 终态 → 中文口径（文案进的是站内信/报告，不是状态字段） */
const LABEL: Record<string, string> = { approved: '通过', rejected: '驳回' };

/**
 * 真实实现。分流（review-result-email-report 后是两条互斥路径）：
 *
 * A. 未配 `authorEmailDomain`（现状，逐字保留）：
 *   1. 取该提交的 `commits.author`（svn 用户名）；
 *   2. 与 `users.username` **精确匹配**（大小写敏感，与 svn 口径一致才映射）——命中 → 投 direct job；
 *   3. 映射不到 → **只给 admin 写站内信** + 写审计 `review/info{reason:'author-unmapped', author}`。
 *
 * B. 配了 `authorEmailDomain`（规则邮箱直发，取代 A 的整条 mapped 路径——命中平台账号也只发邮件）：
 *   1. `deriveAuthorEmail(author, domain)`；推导不出（author 全数字/空）→ admin 站内信 +
 *      审计 `{reason:'author-email-empty'}`；
 *   2. 推导出地址 → 汇总报告数据（评论/表态/被指派人/变更文件数）→ `renderReviewReport`
 *      → 投 `email` 载荷，worker 经项目 email 渠道直发；无渠道/发送失败的兜底在 worker 侧
 *      （那里才有渠道解密与 SMTP 能力）。
 *
 * 项目行缺失（外键已被级联删）→ 直接返回，不写任何行（两条路径共用）。
 *
 * **不设 jobId**：`notifyJobId(projectId, 'review-done:<id>')` 会产出 4 段冒号，bullmq 直接抛
 * `Custom Id cannot contain :`（见 dto.ts 的契约注释）。去重本来也不需要——能走到这里的只有
 * 「条件更新赢家的那一次终态流转」。
 */
export function createReviewResultNotifier(
  ds: DataSource,
  queue: Queue<NotifyJobData>,
  opts: ReviewResultNotifierOpts = {},
): ReviewResultNotifier {
  const domain = opts.authorEmailDomain?.trim() || undefined;
  return async (review: ReviewEntity) => {
    const project = (
      await ds.query(`SELECT name, svn_url FROM projects WHERE id=$1`, [review.projectId])
    ) as Array<{ name: string; svn_url: string | null }>;
    if (!project[0]) {
      logWarn('reviews', `项目 ${review.projectId} 不存在，跳过评审结果回流（评审 ${review.id}）`);
      return;
    }
    const projectName = project[0].name;
    const label = LABEL[review.status] ?? review.status;
    const title = `评审${label}：${projectName} r${review.revision}`;
    const body = `项目「${projectName}」的提交 r${review.revision} 的评审已${label}。`;
    const link = `/reviews/${review.id}`;

    const rows = (await ds.query(
      `SELECT author, changed_files FROM commits WHERE project_id=$1 AND revision=$2`,
      [review.projectId, review.revision],
    )) as Array<{ author: string; changed_files: string[] | null }>;
    const author = rows[0]?.author;

    if (domain) {
      await reportByEmail(ds, queue, review, project[0], rows[0], domain, opts, { title, body, link });
      return;
    }

    if (typeof author !== 'string' || author === '') {
      await unmapped(ds, review.projectId, title, body, link, String(author ?? ''), 'author-unmapped');
      return;
    }
    // 精确匹配（大小写敏感）：PG 的 text '=' 天然区分大小写，不要改成 ILIKE
    const users = (await ds.query(`SELECT id FROM users WHERE username=$1`, [author])) as Array<{ id: number }>;
    if (!users[0]) {
      await unmapped(ds, review.projectId, title, body, link, author, 'author-unmapped');
      return;
    }

    await queue.add(
      'notify',
      {
        projectId: review.projectId,
        revisions: [review.revision],
        batchId: `review-done:${review.id}`,
        direct: { userIds: [users[0].id], title, body, link, level: 'info' },
      },
      { removeOnComplete: true },
    );
  };
}

/** 规则邮箱直发路径：推导不出地址走 admin 兜底；推出地址则汇总数据 + 投 email 载荷 */
async function reportByEmail(
  ds: DataSource,
  queue: Queue<NotifyJobData>,
  review: ReviewEntity,
  project: { name: string; svn_url: string | null },
  commit: { author: string; changed_files: string[] | null } | undefined,
  domain: string,
  opts: ReviewResultNotifierOpts,
  fallback: { title: string; body: string; link: string },
): Promise<void> {
  const author = commit?.author;
  const address = typeof author === 'string' && author !== '' ? deriveAuthorEmail(author, domain) : null;
  if (!address) {
    await unmapped(ds, review.projectId, fallback.title, fallback.body, fallback.link, String(author ?? ''), 'author-email-empty');
    return;
  }

  // 报告数据源三查：评论（AI+人工）、表态、被指派人用户名。都在终态后定型，无竞态窗口。
  const comments = (await ds.query(
    `SELECT c.source, c.body, c.path, c.line, u.username AS author_name
       FROM review_comments c LEFT JOIN users u ON u.id = c.author_id
      WHERE c.review_id=$1 ORDER BY c.id`,
    [review.id],
  )) as Array<{ source: string; body: string; path: string | null; line: number | null; author_name: string | null }>;
  const verdictRows = (await ds.query(
    `SELECT u.username, v.verdict FROM review_verdicts v JOIN users u ON u.id = v.user_id
      WHERE v.review_id=$1 ORDER BY v.id`,
    [review.id],
  )) as Array<{ username: string; verdict: 'approved' | 'rejected' }>;
  const assigneeRows = (await ds.query(
    `SELECT username FROM users WHERE id = ANY($1)`,
    [review.assigneeIds ?? []],
  )) as Array<{ username: string }>;

  const aiComments: ReviewReportComment[] = comments
    .filter((c) => c.source === 'ai')
    .map((c) => ({ ...parseAiCommentBody(c.body), path: c.path, line: c.line }));

  const input: ReviewReportInput = {
    reviewId: review.id,
    revision: review.revision,
    status: review.status as 'approved' | 'rejected',
    createdAt: new Date(review.createdAt).toISOString(),
    decidedAt: review.decidedAt ? new Date(review.decidedAt).toISOString() : null,
    aiState: review.aiState,
    aiEngine: review.aiEngine,
    aiError: review.aiError,
    project: { name: project.name, svnUrl: project.svn_url ?? '' },
    changedFiles: Array.isArray(commit?.changed_files) ? commit.changed_files.length : 0,
    assignees: assigneeRows.map((r) => r.username),
    aiComments,
    humanComments: comments
      .filter((c) => c.source === 'human' && c.author_name)
      .map((c) => ({ author: c.author_name!, body: c.body })),
    verdicts: verdictRows.map((v) => ({ username: v.username, verdict: v.verdict })),
  };
  const msg = renderReviewReport(input, { webBaseUrl: opts.webBaseUrl });

  await queue.add(
    'notify',
    {
      projectId: review.projectId,
      revisions: [review.revision],
      batchId: `review-report:${review.id}`,
      email: { address, title: msg.title, body: msg.markdown, ...(msg.url ? { url: msg.url } : {}) },
    },
    { removeOnComplete: true },
  );
}

/** 提交人收不到（账号映射不到 / 邮箱推导不出）：通知 admin 兜底 + 审计留痕（两者都不能把终态流转带崩） */
async function unmapped(
  ds: DataSource,
  projectId: number,
  title: string,
  body: string,
  link: string,
  author: string,
  reason: 'author-unmapped' | 'author-email-empty',
): Promise<void> {
  const why =
    reason === 'author-email-empty'
      ? `svn 提交人「${author}」按规则（剥尾部数字）推导不出邮箱，请人工转达。`
      : `未能在平台用户里找到提交人「${author}」，请人工转达。`;
  try {
    await writeInboxToAdmins(ds, projectId, `评审结果未能通知到提交人：${title}`, `${body}${why}`, link, 'info');
    await ds.query(`INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,'review','info',$2)`, [
      projectId,
      JSON.stringify({ reason, author }),
    ]);
  } catch (e) {
    logWarn('reviews', `项目 ${projectId} 提交人未映射的兜底通知/审计失败：${e instanceof Error ? e.message : String(e)}`);
  }
}
