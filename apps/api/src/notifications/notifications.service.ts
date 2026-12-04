import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { IsNull } from 'typeorm';
import {
  isNotificationResendEmailPayload,
  parseLegacyReviewReportFallback,
  writeInbox,
  writeInboxToAdmins,
  type NotificationResendEmailPayload,
  type NotifyJobData,
  type NotifyLevel,
} from '@kb/shared';
import { NotificationEntity } from '@kb/db';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { ReviewQueues } from '../reviews/reviews.module';

/** 通知中心列表的一行（前端直接用；时间统一序列化成 ISO 字符串） */
export interface NotificationView {
  id: number;
  title: string;
  body: string;
  link: string | null;
  level: NotifyLevel;
  readAt: string | null;
  createdAt: string;
  projectId: number | null;
  /** 是否可重发（评审报告邮件兜底）；载荷本身绝不下发 */
  canResend: boolean;
}

/** GET /notifications 的响应：分页 + **全量未读数**（角标与列表同源，前端不必再发一次请求） */
export interface NotificationPage {
  total: number;
  page: number;
  pageSize: number;
  unread: number;
  items: NotificationView[];
}

export const NOTIFICATION_PAGE_SIZE_DEFAULT = 20;
export const NOTIFICATION_PAGE_SIZE_MAX = 100;

/**
 * 分页参数钳位。查询串里的一切都是字符串且可缺省/可乱填，故：非法 → 默认值，
 * 超上限 → 钳到上限。**不抛 400**：翻页越界是浏览行为，不该给用户一个红框。
 *
 * 形参按 `unknown` 收：`@Query()` 里的同名属性在运行时是**字符串**，只在类型上被写成 `number`
 * （ParseIntPipe 不作用于查询对象属性），故这里必须按「可能是字符串」防御，不能信类型标注。
 */
export function clampPageSize(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 1) return NOTIFICATION_PAGE_SIZE_DEFAULT;
  return Math.min(Math.floor(n), NOTIFICATION_PAGE_SIZE_MAX);
}

export function clampPage(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

/** 站内信读取面（写入面见下方 `write`/`writeToAdmins`）。
 *
 * **站内信不是「渠道之一」，而是永远写入的落点**（design §3.6）：用户未配地址、
 * 项目未配渠道、渠道投递失败——三种情况下站内信都必须写入。因此这里刻意不做
 * 「是否已配渠道」的判断，写入永远是成功路径；调用方也不要在这里做条件分支。
 *
 * SQL 归口在 `@kb/shared`（T8 修复轮 I-2）：T9/T10 的通知编排在 worker，而 worker 拿不到
 * 本服务，故写入逻辑必须落在两边都能依赖的 shared——本服务只做委托，不内联任何 INSERT。
 * 长度防御（截断）同样在写入面统一，见 `@kb/shared` 的 inbox 实现。
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    /** 复用 ReviewsModule 的 QUEUE_NOTIFY fail-fast 生产者（重发入队） */
    private readonly queues: ReviewQueues,
  ) {}

  /** 写一条站内信给单个用户，返回新行 id。link 为站内相对路径；level 默认 'info' */
  async write(
    userId: number,
    projectId: number | null,
    title: string,
    body: string,
    link: string | null,
    level: NotifyLevel = 'info',
  ): Promise<number> {
    return writeInbox(this.ds, userId, projectId, title, body, link, level);
  }

  /** 广播给全部管理员（项目级配置无人订阅时的兜底收件人），返回写入行数 */
  async writeToAdmins(
    projectId: number | null,
    title: string,
    body: string,
    link: string | null,
    level: NotifyLevel = 'info',
  ): Promise<number> {
    return writeInboxToAdmins(this.ds, projectId, title, body, link, level);
  }

  // -------------------------------------------------------------------------
  // 读取面（T16 通知中心）。**每个方法都以 userId 为第一个入参**，且 userId 只由控制器
  // 从 `req.session.userId` 取——与 SubscriptionsService 同一条越权防线。
  // -------------------------------------------------------------------------

  /**
   * 分页列出本人的站内信。`unread` 是**全量**未读数（与筛选无关）：它同时是导航角标的来源，
   * 若跟着 `unreadOnly` 变，点进「只看未读」后角标就会失真。
   */
  async list(
    userId: number,
    f: { page: number; pageSize: number; unreadOnly?: boolean },
  ): Promise<NotificationPage> {
    const page = clampPage(f?.page);
    const pageSize = clampPageSize(f?.pageSize);
    const unreadOnly = f?.unreadOnly === true;
    const where = unreadOnly ? 'user_id=$1 AND read_at IS NULL' : 'user_id=$1';

    // total 用窗口函数与行数据一次查完：分页页与总数各自一次往返，会出现「总数已含新行、
    // 页数据还没有」的错位。count(*) OVER () 算的是**过滤后**的总数（= 本页游标的分页依据）。
    // 排序：created_at DESC + id DESC 兜底——同一批写入常落在同一秒，只按时间排序时分页会漂移
    // （第二页可能重复/漏掉第一页的行）。
    const rows = (await this.ds.query(
      `SELECT id, title, body, link, level, read_at, created_at, project_id,
              (resend_payload IS NOT NULL) AS has_resend_payload,
              count(*) OVER () AS total
         FROM notifications
        WHERE ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT $2 OFFSET $3`,
      [userId, pageSize, (page - 1) * pageSize],
    )) as Array<{
      id: number;
      title: string;
      body: string;
      link: string | null;
      level: NotifyLevel;
      read_at: Date | null;
      created_at: Date;
      project_id: number | null;
      has_resend_payload: boolean;
      total: string | number;
    }>;

    const unreadRows = (await this.ds.query(
      `SELECT count(*)::int AS c FROM notifications WHERE user_id=$1 AND read_at IS NULL`,
      [userId],
    )) as Array<{ c: number }>;

    // 空页时窗口函数没有行可依附，total 取 0（此时该用户确实没有匹配行）
    const total = rows.length > 0 ? Number(rows[0].total) : 0;
    return {
      total,
      page,
      pageSize,
      unread: unreadRows[0]?.c ?? 0,
      items: rows.map((r) => ({
        id: r.id,
        title: r.title,
        body: r.body,
        link: r.link,
        level: r.level,
        readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
        createdAt: new Date(r.created_at).toISOString(),
        projectId: r.project_id,
        // 有结构化载荷，或旧兜底通知正文能解析出完整地址/报告/token 链接 → 可重发
        canResend: r.has_resend_payload || parseLegacyReviewReportFallback(r.title, r.body) !== null,
      })),
    };
  }

  /**
   * 标记一条为已读。非本人（或不存在）→ 404（不泄露存在性），与订阅删除同口径。
   *
   * 归属判定靠 `WHERE id=$1 AND user_id=$2` 一条语句完成「查 + 写」，**不先查再写**。
   * 用 repository 的 `update` 而不是裸 SQL：typeorm 的裸 `query()` 对 **UPDATE/DELETE** 一律返回
   * `[rows, rowCount]` 二元组（`raw.command` 分支，见 PostgresQueryRunner），`rows.length` 恒为 2，
   * 「不是你的」会被当成「改到了」→ **越权已读静默成功**。`affected` 没有这个歧义。
   */
  async markRead(userId: number, id: number): Promise<void> {
    const result = await this.ds
      .getRepository(NotificationEntity)
      .update({ id, userId }, { readAt: () => 'now()' });
    if (!result.affected) throw new HttpException('通知不存在', HttpStatus.NOT_FOUND);
  }

  /**
   * 全部标为已读，返回**真正受影响的行数**（= 调用前的未读数）。
   *
   * `read_at IS NULL` 这个条件不能省：省掉它会让 updated 恒等于总行数，「已读」也会被重写
   * （丢失首次阅读时间）；同时它也让重复调用自然回 0（幂等）。计数同样只认 `affected`。
   */
  async markAllRead(userId: number): Promise<number> {
    const result = await this.ds
      .getRepository(NotificationEntity)
      .update({ userId, readAt: IsNull() }, { readAt: () => 'now()' });
    return result.affected ?? 0;
  }

  /**
   * 通知中心重发（notification-resend-email）：只允许重发**本人**通知行里的评审报告邮件兜底。
   *
   * 优先用结构化 `resend_payload`；功能上线前的旧兜底通知没有载荷，按正文解析。
   * 原样复用地址/标题/正文/链接，不重新生成 token；入队后由 worker 直发。
   * 失败（无载荷/无法解析/项目已删）明确拒绝，不猜测目标。
   */
  async resend(userId: number, id: number): Promise<void> {
    const rows = (await this.ds.query(
      `SELECT id, project_id, title, body, resend_payload
         FROM notifications WHERE id=$1 AND user_id=$2`,
      [id, userId],
    )) as Array<{
      id: number;
      project_id: number | null;
      title: string;
      body: string;
      resend_payload: unknown;
    }>;
    const row = rows[0];
    if (!row) throw new HttpException('通知不存在', HttpStatus.NOT_FOUND);

    const payload: NotificationResendEmailPayload | null = isNotificationResendEmailPayload(row.resend_payload)
      ? row.resend_payload
      : parseLegacyReviewReportFallback(row.title, row.body);
    if (!payload) throw new HttpException('该通知没有可重发的邮件载荷', HttpStatus.CONFLICT);
    if (row.project_id === null) throw new HttpException('通知关联的项目不存在', HttpStatus.CONFLICT);

    const job: NotifyJobData = {
      projectId: Number(row.project_id),
      revisions: [],
      // email 分支不使用 revisions/batchId，但载荷校验要求 batchId 为非空字符串
      batchId: `notification-resend-${id}-${Date.now()}`,
      email: {
        address: payload.address,
        title: payload.title,
        body: payload.body,
        ...(payload.url ? { url: payload.url } : {}),
      },
      resendOf: id,
    };
    await this.queues.notify.add('notify', job, { removeOnComplete: true });
  }
}
