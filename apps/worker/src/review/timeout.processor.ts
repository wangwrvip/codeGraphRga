import type { DataSource } from 'typeorm';
import type { ReviewStatus } from '@kb/shared';
import { logInfo, logWarn } from '@kb/shared';
import type { NotifyProcessor } from '../notify/notify.processor';
import { writeAudit } from '../sync/audit';

export interface TimeoutDeps {
  ds: DataSource;
  notify: NotifyProcessor;
}

/** reviews 行投影：join projects 取项目名（提醒文案要项目口径） */
interface TimeoutRow {
  id: number;
  project_id: number;
  revision: number;
  status: ReviewStatus;
  assignee_ids: number[];
  project_name: string;
  /** project-disable：项目停用时刻；非空 ⇒ 本项目已停用，超时提醒/升级静默 */
  disabled_at: Date | null;
}

/** 终态：评审已经定稿，任何超时提醒都不再有意义 */
const TERMINAL: readonly ReviewStatus[] = ['approved', 'rejected'];

/** 升级提醒的审计原因（同时是「最多一次」的去重键，见 run） */
const ESCALATED = 'timeout-escalated';

/** remind 只催未表态者（D6）：assignee − 已表态 = 收件人（保持 assignee 顺序） */
export function pendingRemindRecipients(assigneeIds: number[], votedUserIds: number[]): number[] {
  const voted = new Set(votedUserIds);
  return assigneeIds.filter((id) => !voted.has(id));
}

/**
 * 超时提醒的消费层（T13）。
 *
 * 纪律：
 * 1. **不自动改状态**（design §7）：提醒只是「催」，评审的定稿权始终在人手里；
 *    超时不会把 status 推进成 approved/rejected，也不会写 decided_at/decided_by。
 * 2. **终态即静默**：延迟任务可能在评审定稿之后才炸出来（正常竞态，不是异常），
 *    这时什么都不做——否则会被当成一次真实的超时事故，把已经结束的评审重新推上桌面。
 * 3. **升级最多一次**：升级任务本身可能被重投，去重键取「本项目已有一条
 *    `review/info{reason:'timeout-escalated', reviewId}` 审计」——落在审计里而不是内存里，
 *    跨进程重启、多 worker 实例同样有效。
 */
export class TimeoutProcessor {
  private readonly ds: DataSource;
  private readonly notify: NotifyProcessor;

  constructor(deps: TimeoutDeps) {
    this.ds = deps.ds;
    this.notify = deps.notify;
  }

  /** escalate=false → 提醒评审人；escalate=true → 升级提醒 admin（最多一次） */
  async run(reviewId: number, escalate: boolean): Promise<void> {
    const row = await this.review(reviewId);
    if (!row) {
      // 评审被删（项目删除级联）后延迟任务仍会按时炸出来：这是正常竞态，不是错误
      logWarn('review-timeout', `评审 ${reviewId} 不存在，跳过${escalate ? '升级' : ''}提醒`);
      return;
    }
    if (TERMINAL.includes(row.status)) return;

    // project-disable（D6）：停用项目的超时提醒/升级静默。位置在两个更强的早退（!row / 终态）之后、
    // 任何 notify/audit 之前 ⇒ 零副作用。**绝不改评审状态**：只有人的表态能定稿（与 AI 同口径）。
    // **不写审计**（否则每次超时都往时间线丢噪声）——副作用是升级去重键不落，恢复后升级会重新完整触发一次
    // 提醒，这正是期望行为（恢复后重新计时提醒是对的，见 design §5）。
    if (row.disabled_at) {
      logInfo('review-timeout', `项目 ${row.project_id} 已停用，跳过${escalate ? '升级' : ''}提醒（评审 ${reviewId}）`);
      return;
    }

    if (escalate) {
      if (await this.alreadyEscalated(row.project_id, reviewId)) return;
      logInfo('review-timeout', `评审超时升级：评审 ${reviewId}（${row.project_name} r${row.revision}）通知 admin`);
      await this.notify.notifyUsers(
        row.project_id,
        await this.adminIds(),
        {
          title: `评审超时升级：${row.project_name} r${row.revision}`,
          markdown: `项目「${row.project_name}」的提交 r${row.revision} 已超过评审时限仍未定稿，请跟进。`,
          // alert：升级是超时链路的最后一道，受静默时段限制就失去了升级的意义（design §3.5）
          level: 'alert',
        },
        `/reviews/${reviewId}`,
      );
      await this.audit(row.project_id, { reason: ESCALATED, reviewId, revision: row.revision });
      return;
    }

    const voted = (await this.ds.query(
      `SELECT user_id FROM review_verdicts WHERE review_id=$1`, [reviewId],
    )) as Array<{ user_id: number }>;
    const recipients = pendingRemindRecipients(row.assignee_ids ?? [], voted.map((v) => v.user_id));
    if (recipients.length === 0) return;   // 全员已表态的竞态窗口：静默跳过（终态检查在前兜常态）
    logInfo(
      'review-timeout',
      `评审超时提醒：评审 ${reviewId}（${row.project_name} r${row.revision}）提醒 ${recipients.length} 位未表态评审人`,
    );
    await this.notify.notifyUsers(
      row.project_id,
      recipients,
      {
        title: `评审超时提醒：${row.project_name} r${row.revision}`,
        markdown: `项目「${row.project_name}」的提交 r${row.revision} 仍在等待你的评审，请尽快处理。`,
        level: 'info',
      },
      `/reviews/${reviewId}`,
    );
    await this.audit(row.project_id, { reason: 'timeout-reminded', reviewId, revision: row.revision });
  }

  private async review(reviewId: number): Promise<TimeoutRow | null> {
    const rows = (await this.ds.query(
      `SELECT r.id, r.project_id, r.revision, r.status, r.assignee_ids, p.name AS project_name, p.disabled_at
         FROM reviews r JOIN projects p ON p.id = r.project_id
        WHERE r.id=$1`,
      [reviewId],
    )) as TimeoutRow[];
    return rows[0] ?? null;
  }

  /** 升级去重闸：本项目已有这条评审的升级审计 → 已经升级过，不再刷 admin 收件箱 */
  private async alreadyEscalated(projectId: number, reviewId: number): Promise<boolean> {
    const rows = (await this.ds.query(
      `SELECT id FROM sync_events
        WHERE project_id=$1 AND kind='review' AND status='info'
          AND detail->>'reason' = $2 AND detail->>'reviewId' = $3
        LIMIT 1`,
      [projectId, ESCALATED, String(reviewId)],
    )) as Array<{ id: number }>;
    return rows.length > 0;
  }

  private async adminIds(): Promise<number[]> {
    const rows = (await this.ds.query(`SELECT id FROM users WHERE role='admin' ORDER BY id`)) as Array<{ id: number }>;
    return rows.map((r) => r.id);
  }

  /** 审计失败不得打断提醒（提醒本身已经发出去了） */
  private async audit(projectId: number, detail: Record<string, unknown>): Promise<void> {
    try {
      await writeAudit(this.ds, projectId, 'review', 'info', detail);
    } catch (e) {
      logWarn('review-timeout', `项目 ${projectId} 审计未写入：${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
