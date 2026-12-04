import type { NotifyLevel } from '../constants';
import type { NotificationResendEmailPayload } from './resend';

/**
 * 站内信写入面（api 与 worker 共用同一份实现）。
 *
 * 归口在 shared 的原因（T8 修复轮 I-2）：T9/T10 的通知编排在 **worker**，而 api 的
 * NotificationsService 在 **apps/api**，worker 拿不到它；worker 侧原本已有一份同构的内联 INSERT。
 * SQL 落在这里，api 的 NotificationsService 只做委托、worker 将来直接调——生产路径上只此一份。
 *
 * 依赖纪律：只接收**最小查询接口**（`DataSource` 天然满足），**不 import @kb/db 的实体**——
 * 与三渠道实现同一约束，避免 shared 反向依赖 typeorm 实体与迁移。
 *
 * 语义（design §3.6）：站内信不是「渠道之一」，而是**永远写入的落点**（未配地址、未配渠道、
 * 渠道投递失败都要写）。故写入面不做任何条件分支，也不抛业务错误。
 */
export interface SqlExecutor {
  query(sql: string, params?: unknown[]): Promise<unknown[]>;
}

/**
 * 防御性截断上限。写入面是「永不失败」的落点，不该因为上游（模板/远端文本）过长而写不进去。
 * 口径照 worker 的 `watch-worker.service.ts` 内联 INSERT（title 200 / body 1000）；
 * link 按 `notifications.link` 的列宽 512。
 */
export const INBOX_MAX_TITLE = 200;
export const INBOX_MAX_BODY = 1000;
export const INBOX_MAX_LINK = 512;

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** 写一条站内信给单个用户，返回新行 id。link 为站内相对路径；level 默认 'info' */
export async function writeInbox(
  ds: SqlExecutor,
  userId: number,
  projectId: number | null,
  title: string,
  body: string,
  link: string | null,
  level: NotifyLevel = 'info',
): Promise<number> {
  const rows = await ds.query(
    `INSERT INTO notifications (user_id, project_id, title, body, link, level) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [
      userId,
      projectId,
      clip(title, INBOX_MAX_TITLE),
      clip(body, INBOX_MAX_BODY),
      link === null ? null : clip(link, INBOX_MAX_LINK),
      level,
    ],
  );
  return (rows[0] as { id: number }).id;
}

/** 广播给全部管理员（项目级配置无人订阅时的兜底收件人），返回写入行数。
 *
 * `resend` 仅评审报告邮件失败兜底使用（notification-resend-email）：保存原始邮件载荷供
 * 通知中心「重发」原样复用。其它调用方省略即不写该列（NULL）。 */
export async function writeInboxToAdmins(
  ds: SqlExecutor,
  projectId: number | null,
  title: string,
  body: string,
  link: string | null,
  level: NotifyLevel = 'info',
  resend?: NotificationResendEmailPayload,
): Promise<number> {
  const rows = await ds.query(
    `INSERT INTO notifications (user_id, project_id, title, body, link, level, resend_payload)
     SELECT id, $1, $2, $3, $4, $5, $6::jsonb FROM users WHERE role = 'admin'
     RETURNING id`,
    [
      projectId,
      clip(title, INBOX_MAX_TITLE),
      clip(body, INBOX_MAX_BODY),
      link === null ? null : clip(link, INBOX_MAX_LINK),
      level,
      resend === undefined ? null : JSON.stringify(resend),
    ],
  );
  return rows.length;
}
