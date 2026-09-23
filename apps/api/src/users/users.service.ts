import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import type { UserRole } from '@kb/shared';
import { writeAudit } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { assertEmail, assertPassword, assertRole, assertUsername } from './users.validation';

/** 用户检索的出口形状：**只有这三列**（安全面，见 list 的注释） */
export interface UserBrief {
  id: number;
  username: string;
  role: UserRole;
}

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

/** 检索结果上限：管理端的「选人」控件是渐进搜索，不需要一次拉全表 */
const LIMIT = 50;

/**
 * 用户检索（管理端选评审人 / 订阅人用）。
 *
 * **响应形状是安全面**：SELECT 显式列出三列，永不 `SELECT *`——`users` 表有 `password_hash`，
 * 一次 `*` 就会把 bcrypt 串送进响应体与前端日志。集成用例对这条有逐字段断言。
 */
@Injectable()
export class UsersService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /** 按用户名模糊检索（大小写不敏感）；`q` 为空 → 返回前 LIMIT 个用户 */
  async list(q?: string): Promise<UserBrief[]> {
    const keyword = typeof q === 'string' ? q.trim() : '';
    return (await this.ds.query(
      `SELECT id, username, role FROM users
        WHERE ($1 = '' OR username ILIKE '%' || $1 || '%')
        ORDER BY id
        LIMIT ${LIMIT}`,
      [keyword],
    )) as UserBrief[];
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
}
