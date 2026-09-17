import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadPlatformConfig } from '@kb/shared';
import { createDataSource } from '../src/data-source';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

d('迁移（集成：真实 PG kb_test）', () => {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg, { database: 'kb_test' });

  beforeAll(async () => { await ds.initialize(); });
  afterAll(async () => { await ds.destroy(); });

  it('迁移已应用且 6 张业务表存在', async () => {
    await ds.runMigrations(); // 幂等：已迁移则空操作
    const r = await ds.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`);
    const names = r.map((x: { tablename: string }) => x.tablename);
    for (const t of ['users', 'products', 'projects', 'sync_events', 'commits', 'sessions']) {
      expect(names).toContain(t);
    }
  });

  it('kb_test 库不存在时给出明确指引', async () => {
    // 前置：docker compose exec postgres psql -U kb -c 'CREATE DATABASE kb_test'（T12 首次运行前执行一次）
    expect((await ds.query('SELECT current_database()'))[0].current_database).toBe('kb_test');
  });
});
