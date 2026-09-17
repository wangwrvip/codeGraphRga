import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

@Injectable()
export class AuthService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  async verify(username: string, password: string): Promise<{ id: number; username: string; role: 'admin' | 'user' }> {
    const rows: Array<{ id: number; username: string; role: 'admin' | 'user'; password_hash: string }> =
      await this.ds.query('SELECT id, username, role, password_hash FROM users WHERE username=$1', [username]);
    const user = rows[0];
    // 统一 401，不区分"用户不存在/密码错误"，避免用户名枚举
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      throw new HttpException('用户名或密码错误', HttpStatus.UNAUTHORIZED);
    }
    return { id: user.id, username: user.username, role: user.role };
  }

  /** /auth/me：按 session 中的 userId 取当前用户（不依赖 @Roles 路由才填充的 req.user） */
  async me(userId: number): Promise<{ id: number; username: string; role: 'admin' | 'user' }> {
    const rows: Array<{ id: number; username: string; role: 'admin' | 'user' }> = await this.ds.query(
      'SELECT id, username, role FROM users WHERE id=$1',
      [userId],
    );
    if (!rows[0]) throw new HttpException('登录已失效', HttpStatus.UNAUTHORIZED);
    return rows[0];
  }
}
