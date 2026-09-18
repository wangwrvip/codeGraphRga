import { Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { UserRole } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

/** 用户检索的出口形状：**只有这三列**（安全面，见 list 的注释） */
export interface UserBrief {
  id: number;
  username: string;
  role: UserRole;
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
}
