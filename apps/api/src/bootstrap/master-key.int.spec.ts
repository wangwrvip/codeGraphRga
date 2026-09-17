import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig, assertMasterKeyUsable } from '@kb/shared';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('主密钥拒启保护（集成）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });
  beforeAll(async () => { await ds.initialize(); await ds.runMigrations(); });
  afterAll(async () => { await ds.destroy(); });

  it('无密钥且无密文 → 可启动（不抛错）', async () => {
    await ds.query(`DELETE FROM projects WHERE cred_enc IS NOT NULL`);
    await expect(assertMasterKeyUsable(ds, undefined)).resolves.toBeUndefined();
  });

  it('无密钥但有密文 → 拒启（抛错，含配置指引）', async () => {
    await ds.query(`INSERT INTO products (slug, name) VALUES ('mk', 'mk') ON CONFLICT DO NOTHING`);
    const pid = (await ds.query(`SELECT id FROM products WHERE slug='mk'`))[0].id;
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, cred_enc, cred_iv, cred_tag) VALUES ($1,'mkp','mkp','https://x/y','ZW5j','aXY=','dGFn')`,
      [pid],
    );
    await expect(assertMasterKeyUsable(ds, undefined)).rejects.toThrow(/KB_MASTER_KEY/);
    await ds.query(`DELETE FROM projects WHERE slug='mkp'`);
  });

  it('有效密钥 → 不抛错', async () => {
    await expect(assertMasterKeyUsable(ds, Buffer.alloc(32, 1).toString('base64'))).resolves.toBeUndefined();
  });
});
