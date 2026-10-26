import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { writeAudit } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { SessionUser } from '../auth/sessions.guard';

/** 名单一行（GET/PUT 共用出口形状）：只有 id/用户名/加入时间，无任何敏感字段 */
export interface AccessUserItem {
  userId: number;
  username: string;
  addedAt: string;
}
export interface AccessView {
  users: AccessUserItem[];
}

/**
 * PUT body 的 userIds 纯校验（design §5.1）：400 三面（非数组/非正整数数组/含重复）。
 * 导出为纯函数供单测直打；空数组合法 = 清空名单（收紧为仅 admin）。
 */
export function parseUserIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) throw new BadRequestException('userIds 必须是数组');
  if (raw.some((v) => !Number.isInteger(v) || (v as number) <= 0)) {
    throw new BadRequestException('userIds 必须是正整数数组');
  }
  const ids = raw as number[];
  if (new Set(ids).size !== ids.length) throw new BadRequestException('userIds 含重复 id');
  return [...ids];
}

/**
 * 项目可访问用户名单的读写面（design §5.1，整体替换语义同 review-routes 先例）。
 * 校验全在写入前收口、错误全中文；停用用户允许（停用可逆，启用即恢复，名单不联动清理）；
 * admin 用户允许（冗余行无害——判定 admin 短路在前）。
 */
@Injectable()
export class AccessService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async list(projectId: number): Promise<AccessView> {
    await this.requireProject(projectId);
    return this.selectUsers(this.ds, projectId);
  }

  /** 整体替换：先全校验，再在一个事务里 精确增删 + 级联删订阅 + 审计（design §5.1/§5.2/§5.3）。
   *  actor（project-admin-delegation design §5）：操作者标识进审计 detail——admin 与项目管理员可追责区分。 */
  async replace(projectId: number, rawUserIds: unknown, actor: SessionUser): Promise<AccessView> {
    await this.requireProject(projectId);
    const userIds = parseUserIds(rawUserIds);
    await this.requireUsers(userIds);

    return this.ds.transaction(async (mgr) => {
      // 旧名单（含用户名，审计 diff 直接可用）
      const oldRows = (await mgr.query(
        `SELECT pua.user_id, u.username FROM project_user_access pua
         JOIN users u ON u.id = pua.user_id
         WHERE pua.project_id=$1 ORDER BY pua.user_id`,
        [projectId],
      )) as Array<{ user_id: number; username: string }>;
      const oldIds = oldRows.map((r) => r.user_id);
      const removed = oldRows.filter((r) => !userIds.includes(r.user_id));
      const removedIds = removed.map((r) => r.user_id);
      const addedIds = userIds.filter((id) => !oldIds.includes(id));

      // 精确增删（保留未变成员的 added_at；UNIQUE 兜底并发）
      if (removedIds.length > 0) {
        await mgr.query(`DELETE FROM project_user_access WHERE project_id=$1 AND user_id = ANY($2)`, [projectId, removedIds]);
      }
      if (addedIds.length > 0) {
        await mgr.query(
          `INSERT INTO project_user_access (project_id, user_id) SELECT $1, x FROM unnest($2::int[]) AS x
           ON CONFLICT DO NOTHING`,
          [projectId, addedIds],
        );
      }
      // 级联（design §5.2）：移除用户的既有订阅会让 worker 推送隐藏项目动态——事务内一并清除
      if (removedIds.length > 0) {
        await mgr.query(`DELETE FROM subscriptions WHERE project_id=$1 AND user_id = ANY($2)`, [projectId, removedIds]);
      }

      // 审计（硬约束 1：detail 白名单 {action, actor:{id,username,role}, added, removed}——无敏感材料）
      const addedNames = await this.namesOf(mgr as unknown as DataSource, addedIds);
      await writeAudit(mgr, projectId, 'project-access', 'ok', {
        action: 'set',
        actor: { id: actor.id, username: actor.username, role: actor.role },
        added: addedIds.map((id) => ({ id, username: addedNames.get(id) ?? '' })),
        removed: removed.map((r) => ({ id: r.user_id, username: r.username })),
      });
      return this.selectUsers(mgr as unknown as DataSource, projectId);
    });
  }

  /** 当前名单（JOIN users 回显用户名；mgr|ds 双形态：事务内与独立查询各用各的） */
  private async selectUsers(conn: DataSource, projectId: number): Promise<AccessView> {
    const rows = (await conn.query(
      `SELECT pua.user_id, u.username, pua.created_at FROM project_user_access pua
       JOIN users u ON u.id = pua.user_id
       WHERE pua.project_id=$1 ORDER BY pua.user_id`,
      [projectId],
    )) as Array<{ user_id: number; username: string; created_at: Date | string }>;
    return {
      users: rows.map((r) => ({
        userId: Number(r.user_id),
        username: r.username,
        addedAt: new Date(r.created_at).toISOString(),
      })),
    };
  }

  /** 项目不存在 → 404（与 review-routes 同文案） */
  private async requireProject(projectId: number): Promise<void> {
    const rows = (await this.ds.query(`SELECT id FROM projects WHERE id=$1`, [projectId])) as Array<{ id: number }>;
    if (!rows[0]) throw new NotFoundException('项目不存在');
  }

  /** userId 必须真实存在 → 404 且指明缺失 id（design §5.1；停用/admin 用户放行）。
   *  customization-entry：customizer 是专职录入角色，进白名单会静默击穿「录入员无项目权限」
   *  不变量（canAccess 放行后只读面全开）——在写入口直接 400 拒绝，而不是靠管理纪律。 */
  private async requireUsers(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    const rows = (await this.ds.query(
      `SELECT id, username, role FROM users WHERE id = ANY($1)`, [ids],
    )) as Array<{ id: number; username: string; role: string }>;
    const found = new Set(rows.map((r) => Number(r.id)));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length > 0) throw new NotFoundException(`用户不存在：${missing.join(', ')}`);
    const customizers = rows.filter((r) => r.role === 'customizer');
    if (customizers.length > 0) {
      throw new BadRequestException(`定制录入员不可加入项目白名单：${customizers.map((r) => r.username).join(', ')}`);
    }
  }

  /** id → username（审计 detail 用；查不到给空串——存在性已由 requireUsers 保证，此处只兜底） */
  private async namesOf(conn: DataSource, ids: number[]): Promise<Map<number, string>> {
    if (ids.length === 0) return new Map();
    const rows = (await conn.query(`SELECT id, username FROM users WHERE id = ANY($1)`, [ids])) as Array<{ id: number; username: string }>;
    return new Map(rows.map((r) => [Number(r.id), r.username]));
  }
}
