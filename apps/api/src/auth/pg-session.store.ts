import { randomBytes } from 'node:crypto';
import { Store, type SessionData } from 'express-session';
import type { DataSource } from 'typeorm';
import { SESSION_TTL_MS } from '@kb/shared';

export class PgSessionStore extends Store {
  constructor(private readonly ds: DataSource, private readonly ttlMs = SESSION_TTL_MS) {
    super();
    // 每小时清理过期 session（内网小并发，简单定时即可）
    setInterval(() => { void this.prune(); }, 3600_000).unref();
  }

  override get(sid: string, cb: (err: unknown, session?: SessionData | null) => void): void {
    this.ds.query('SELECT user_id, expires_at FROM sessions WHERE sid=$1', [sid])
      .then((rows: Array<{ user_id: number; expires_at: Date }>) => {
        if (!rows[0]) return cb(null, null);
        if (new Date(rows[0].expires_at).getTime() < Date.now()) {
          return void this.destroy(sid, () => cb(null, null));
        }
        // 列式存储需回填 cookie 形状：express-session createSession 会读 sess.cookie.expires
        cb(null, { userId: rows[0].user_id, cookie: { expires: new Date(rows[0].expires_at) } } as SessionData);
      })
      .catch((e) => cb(e));
  }

  override set(sid: string, session: SessionData, cb?: (err?: unknown) => void): void {
    const expires = session.cookie?.expires ?? new Date(Date.now() + this.ttlMs);
    if (session.userId === undefined) return cb?.();
    this.ds.query(
      `INSERT INTO sessions (sid, user_id, expires_at) VALUES ($1,$2,$3)
       ON CONFLICT (sid) DO UPDATE SET user_id=EXCLUDED.user_id, expires_at=EXCLUDED.expires_at`,
      [sid, session.userId, expires],
    ).then(() => cb?.(), (e) => cb?.(e));
  }

  override destroy(sid: string, cb?: (err?: unknown) => void): void {
    this.ds.query('DELETE FROM sessions WHERE sid=$1', [sid]).then(() => cb?.(), (e) => cb?.(e));
  }

  /** 滑动过期：每次请求触达即顺延 TTL */
  override touch(sid: string, session: SessionData, cb?: () => void): void {
    const expires = session.cookie?.expires ?? new Date(Date.now() + this.ttlMs);
    this.ds.query('UPDATE sessions SET expires_at=$2 WHERE sid=$1', [sid, expires]).then(() => cb?.(), () => cb?.());
  }

  async prune(): Promise<void> {
    await this.ds.query('DELETE FROM sessions WHERE expires_at < now()');
  }
}

export function newSid(): string {
  return randomBytes(24).toString('hex');
}
