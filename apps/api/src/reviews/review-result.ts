import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import { writeInboxToAdmins, type NotifyJobData } from '@kb/shared';
import type { ReviewEntity } from '@kb/db';

/**
 * 评审到达终态后的**结果回流**（design §4.5）。
 *
 * 为什么是「投队列」而不是「api 直接推」：渠道推送需要渠道凭据的**解密**能力，而设计 §3.2
 * 把解密收口在 worker（主密钥只允许 api 加密 / worker 解密）。于是 api 只负责回答
 * 「通知谁、说什么」，把 `NotifyJobData.direct` 投进 `QUEUE_NOTIFY`，站内信写入与渠道推送
 * 全在 worker 的 `notifyUsers` 收口——api 侧不建任何渠道实现，也不碰密文。
 */
export type ReviewResultNotifier = (review: ReviewEntity) => void | Promise<void>;

/** 注入令牌：ReviewsModule 用真实实现（持 QUEUE_NOTIFY 的 Queue）绑定 */
export const REVIEW_RESULT_NOTIFIER = 'REVIEW_RESULT_NOTIFIER';

/** 默认实现：没有队列时结果回流静默跳过（与 REVIEW_TIMEOUT_REMOVER 的默认值同款） */
export const NOOP_RESULT_NOTIFIER: ReviewResultNotifier = () => undefined;

/** 终态 → 中文口径（文案进的是站内信，不是状态字段） */
const LABEL: Record<string, string> = { approved: '通过', rejected: '驳回' };

/**
 * 真实实现。四步：
 * 1. 取该提交的 `commits.author`（svn 用户名）；
 * 2. 与 `users.username` **精确匹配**（大小写敏感，与 svn 口径一致才映射）——命中 → 投 direct job；
 * 3. 映射不到 → **只给 admin 写站内信** + 写审计 `review/info{reason:'author-unmapped', author}`，
 *    不投 direct job（空收件人的定向通知只会白跑一趟）。这条退化的意义是把「通知没发出去」
 *    变成一条可查的记录，而不是一次静默丢失；
 * 4. 项目行缺失（外键已被级联删）→ 直接返回，不写任何行。
 *
 * **不设 jobId**：`notifyJobId(projectId, 'review-done:<id>')` 会产出 4 段冒号，bullmq 直接抛
 * `Custom Id cannot contain :`（见 dto.ts 的契约注释）。去重本来也不需要——能走到这里的只有
 * 「条件更新赢家的那一次终态流转」。
 */
export function createReviewResultNotifier(ds: DataSource, queue: Queue<NotifyJobData>): ReviewResultNotifier {
  return async (review: ReviewEntity) => {
    const project = (
      await ds.query(`SELECT name FROM projects WHERE id=$1`, [review.projectId])
    ) as Array<{ name: string }>;
    if (!project[0]) {
      console.warn(`[reviews] 项目 ${review.projectId} 不存在，跳过评审结果回流（评审 ${review.id}）`);
      return;
    }
    const projectName = project[0].name;
    const label = LABEL[review.status] ?? review.status;
    const title = `评审${label}：${projectName} r${review.revision}`;
    const body = `项目「${projectName}」的提交 r${review.revision} 的评审已${label}。`;
    const link = `/reviews/${review.id}`;

    const rows = (await ds.query(`SELECT author FROM commits WHERE project_id=$1 AND revision=$2`, [
      review.projectId,
      review.revision,
    ])) as Array<{ author: string }>;
    const author = rows[0]?.author;

    if (typeof author !== 'string' || author === '') {
      await unmapped(ds, review.projectId, title, body, link, String(author ?? ''));
      return;
    }
    // 精确匹配（大小写敏感）：PG 的 text '=' 天然区分大小写，不要改成 ILIKE
    const users = (await ds.query(`SELECT id FROM users WHERE username=$1`, [author])) as Array<{ id: number }>;
    if (!users[0]) {
      await unmapped(ds, review.projectId, title, body, link, author);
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

/** 提交人不在平台：通知 admin 兜底 + 审计留痕（两者都不能把终态流转带崩） */
async function unmapped(
  ds: DataSource,
  projectId: number,
  title: string,
  body: string,
  link: string,
  author: string,
): Promise<void> {
  try {
    await writeInboxToAdmins(
      ds,
      projectId,
      `评审结果未能通知到提交人：${title}`,
      `${body}未能在平台用户里找到提交人「${author}」，请人工转达。`,
      link,
      'info',
    );
    await ds.query(`INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,'review','info',$2)`, [
      projectId,
      JSON.stringify({ reason: 'author-unmapped', author }),
    ]);
  } catch (e) {
    console.warn(`[reviews] 项目 ${projectId} 提交人未映射的兜底通知/审计失败：${e instanceof Error ? e.message : String(e)}`);
  }
}
