import { Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { NotifyLevel } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

/**
 * 站内信写入面（读取面在 T16 的通知中心）。
 *
 * **站内信不是「渠道之一」，而是永远写入的落点**（design §3.6）：用户未配地址、
 * 项目未配渠道、渠道投递失败——三种情况下站内信都必须写入。因此这里刻意不做
 * 「是否已配渠道」的判断，写入永远是成功路径；调用方也不要在这里做条件分支。
 */
@Injectable()
export class NotificationsService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /** 写一条站内信给单个用户，返回新行 id。link 为站内相对路径；level 默认 'info' */
  async write(
    userId: number,
    projectId: number | null,
    title: string,
    body: string,
    link: string | null,
    level: NotifyLevel = 'info',
  ): Promise<number> {
    const rows = await this.ds.query(
      `INSERT INTO notifications (user_id, project_id, title, body, link, level) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [userId, projectId, title, body, link, level],
    );
    return rows[0].id as number;
  }

  /** 广播给全部管理员（项目级配置无人订阅时的兜底收件人），返回写入行数 */
  async writeToAdmins(
    projectId: number | null,
    title: string,
    body: string,
    link: string | null,
    level: NotifyLevel = 'info',
  ): Promise<number> {
    const rows = await this.ds.query(
      `INSERT INTO notifications (user_id, project_id, title, body, link, level)
       SELECT id, $1, $2, $3, $4, $5 FROM users WHERE role = 'admin'
       RETURNING id`,
      [projectId, title, body, link, level],
    );
    return rows.length;
  }
}
