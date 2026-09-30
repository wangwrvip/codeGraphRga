import type { DataSource } from 'typeorm';
import bcrypt from 'bcryptjs';
import { logInfo, type PlatformConfig } from '@kb/shared';

export async function runSeed(ds: DataSource, cfg: PlatformConfig): Promise<void> {
  const userCount = Number((await ds.query('SELECT count(*)::int AS n FROM users'))[0].n);
  if (userCount === 0) {
    if (!cfg.adminUser || !cfg.adminPassword) {
      throw new Error('[启动失败] users 表为空且未配置 KB_ADMIN_USER/KB_ADMIN_PASSWORD，无法引导首个管理员');
    }
    const hash = await bcrypt.hash(cfg.adminPassword, 12);
    await ds.query('INSERT INTO users (username, password_hash, role) VALUES ($1,$2,$3)', [cfg.adminUser, hash, 'admin']);
    logInfo('seed', `已创建首个管理员 ${cfg.adminUser}`);
  }

  const productCount = Number((await ds.query('SELECT count(*)::int AS n FROM products'))[0].n);
  if (productCount === 0) {
    const rows: Array<[string, string]> = [
      ['surveillance', '安防监控'],
      ['router', '路由器'],
      ['industrial-pc', '工控机'],
      ['mcu', '单片机'],
    ];
    for (const [slug, name] of rows) {
      await ds.query('INSERT INTO products (slug, name) VALUES ($1,$2)', [slug, name]);
    }
    logInfo('seed', '已初始化四个产品位');
  }
}
