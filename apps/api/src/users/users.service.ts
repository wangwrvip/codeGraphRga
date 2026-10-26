import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import type { UserRole } from '@kb/shared';
import { writeAudit } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import type { SessionUser } from '../auth/sessions.guard';
import { assertEmail, assertPassword, assertRole, assertUsername } from './users.validation';

/** 管理端用户条目（design §4.3）：list/create/update 的统一出口形状，**不含 password_hash** */
export interface UserAdminItem {
  id: number;
  username: string;
  role: UserRole;
  /** 投递邮箱（user_notify_prefs kind='email' 的 address）；未配置 → null */
  email: string | null;
  /** 停用位：true = 登录与既有会话都被 401 拒绝 */
  disabled: boolean;
}

/** 受限选人条目（project-admin-delegation design §4）：只有选人所需的 id/username——
 *  不含 email（PII）/role/disabled（全局管理面字段），更无 password_hash。 */
export interface UserPickerItem {
  id: number;
  username: string;
}

/** 检索结果上限：管理端的「选人」控件是渐进搜索，不需要一次拉全表 */
const LIMIT = 50;

/**
 * 用户检索（管理端选评审人 / 订阅人用）。
 *
 * **响应形状是安全面**：SELECT 显式列出所需列，永不 `SELECT *`——`users` 表有 `password_hash`，
 * 一次 `*` 就会把 bcrypt 串送进响应体与前端日志。集成用例对这条有逐字段断言。
 */
@Injectable()
export class UsersService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /**
   * 按用户名模糊检索（大小写不敏感）；`q` 为空 → 返回前 LIMIT 个用户。
   * admin-user-management 起 LEFT JOIN 回显 email（user_notify_prefs kind='email'）与 disabled——
   * 只增字段，既有消费方（选评审人控件）零破坏；显式列 SELECT 纪律不变，永不 SELECT *。
   */
  async list(q?: string): Promise<UserAdminItem[]> {
    const keyword = typeof q === 'string' ? q.trim() : '';
    return (await this.ds.query(
      `SELECT u.id, u.username, u.role, u.disabled, p.address AS email
         FROM users u
         LEFT JOIN user_notify_prefs p ON p.user_id = u.id AND p.kind = 'email'
        WHERE ($1 = '' OR u.username ILIKE '%' || $1 || '%')
        ORDER BY u.id
        LIMIT ${LIMIT}`,
      [keyword],
    )) as UserAdminItem[];
  }

  /**
   * 受限选人（GET /admin/projects/:id/access/users）：项目管理员的选人面。
   * 与 list() 同检索范式（trim + ILIKE + ORDER BY id + LIMIT），但显式列只选 id/username——
   * 字段收敛即权限收敛：这个出口上不存在 email/role/disabled 可泄露。
   * 停用用户照常返回（名单允许停用用户、停用可逆，design §4）。
   */
  async listForPicker(q?: string): Promise<UserPickerItem[]> {
    const keyword = typeof q === 'string' ? q.trim() : '';
    return (await this.ds.query(
      `SELECT u.id, u.username FROM users u
        WHERE ($1 = '' OR u.username ILIKE '%' || $1 || '%')
          AND u.role <> 'customizer'   -- customization-entry：录入员不进项目白名单选人器
        ORDER BY u.id
        LIMIT ${LIMIT}`,
      [keyword],
    )) as UserPickerItem[];
  }

  /**
   * POST /admin/users：创建账号（design §4.1）。事务体 = INSERT users + UPSERT 邮箱偏好 + 平台级审计。
   * 重名依赖 users.username 唯一约束的 23505 兜底（先查后插存在竞态，约束才是唯一权威）。
   */
  async create(body: unknown): Promise<UserAdminItem> {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('请求体必须是对象');
    const raw = body as Record<string, unknown>;
    const username = assertUsername(raw.username);
    const password = assertPassword(raw.password);
    const email = assertEmail(raw.email);
    const role = assertRole(raw.role);

    const hash = await bcrypt.hash(password, 12);   // 与 seed 相同 cost
    try {
      return await this.ds.transaction(async (mgr) => {
        const rows = (await mgr.query(
          `INSERT INTO users (username, password_hash, role) VALUES ($1,$2,$3) RETURNING id, username, role`,
          [username, hash, role],
        )) as Array<{ id: number; username: string; role: UserRole }>;
        const user = rows[0];
        await mgr.query(
          `INSERT INTO user_notify_prefs (user_id, kind, address) VALUES ($1,'email',$2)
           ON CONFLICT (user_id, kind) DO UPDATE SET address = EXCLUDED.address, updated_at = now()`,
          [user.id, email],
        );
        await writeAudit(mgr, null, 'user-admin', 'ok', { action: 'create', targetUserId: user.id, username, role });
        return { id: user.id, username: user.username, role: user.role, email, disabled: false };
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('用户名已存在');
      throw e;
    }
  }

  /**
   * PATCH /admin/users/:id：部分更新（与 PATCH /admin/projects/:id 同风格，design §4.2）。
   * 只动提供的字段；每个实际发生的变更各写一条审计（action/reset-password|set-email|disable|enable）。
   * - password：bcrypt 重哈希。已知限制：不踢既有会话（session 无版本号；即时失效由停用承担）。
   * - email：与用户自助入口 PUT /me/notify-prefs/:kind **同一 UPSERT 语义**（同一 SQL 形状，
   *   subscriptions.service.putPref；注释互指）。「后写覆盖」：管理员设置覆盖用户自填，反之亦然。
   * - disabled：true 且目标 = 当前登录 admin → 400（防自锁）；允许停用其他 admin。
   * - username/role **不提供修改**：username 是 commits.author → users.username 评审通知的
   *   exact-match 键，改名破坏历史映射；改角色高危无需求。body 带上即忽略。
   */
  async update(id: number, body: unknown, actor: SessionUser): Promise<UserAdminItem> {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('请求体必须是对象');
    const raw = body as Record<string, unknown>;

    const password = 'password' in raw ? assertPassword(raw.password) : null;
    const email = 'email' in raw ? assertEmail(raw.email) : null;
    const hasDisabled = 'disabled' in raw;
    if (hasDisabled && typeof raw.disabled !== 'boolean') throw new BadRequestException('disabled 必须是布尔值');
    if (password === null && email === null && !hasDisabled) throw new BadRequestException('无可更新字段');

    const targets = (await this.ds.query(`SELECT id, username FROM users WHERE id=$1`, [id])) as Array<{ id: number; username: string }>;
    const target = targets[0];
    if (!target) throw new NotFoundException('用户不存在');
    if (hasDisabled && raw.disabled === true && target.id === actor.id) {
      throw new BadRequestException('不能停用当前登录账号');
    }

    await this.ds.transaction(async (mgr) => {
      if (password !== null) {
        const hash = await bcrypt.hash(password, 12);
        await mgr.query(`UPDATE users SET password_hash=$2 WHERE id=$1`, [id, hash]);
        await writeAudit(mgr, null, 'user-admin', 'ok', { action: 'reset-password', targetUserId: id, username: target.username });
      }
      if (email !== null) {
        await mgr.query(
          `INSERT INTO user_notify_prefs (user_id, kind, address) VALUES ($1,'email',$2)
           ON CONFLICT (user_id, kind) DO UPDATE SET address = EXCLUDED.address, updated_at = now()`,
          [id, email],
        );
        await writeAudit(mgr, null, 'user-admin', 'ok', { action: 'set-email', targetUserId: id, username: target.username });
      }
      if (hasDisabled) {
        await mgr.query(`UPDATE users SET disabled=$2 WHERE id=$1`, [id, Boolean(raw.disabled)]);
        await writeAudit(mgr, null, 'user-admin', 'ok', { action: raw.disabled ? 'disable' : 'enable', targetUserId: id, username: target.username });
      }
    });
    return this.one(id);
  }

  /** 单行取回（与 list 同一 JOIN 形状），作 PATCH 响应 */
  private async one(id: number): Promise<UserAdminItem> {
    const rows = (await this.ds.query(
      `SELECT u.id, u.username, u.role, u.disabled, p.address AS email
         FROM users u
         LEFT JOIN user_notify_prefs p ON p.user_id = u.id AND p.kind = 'email'
        WHERE u.id = $1`,
      [id],
    )) as UserAdminItem[];
    return rows[0];
  }
}
