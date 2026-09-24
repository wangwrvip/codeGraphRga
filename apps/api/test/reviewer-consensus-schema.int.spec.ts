import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig } from '@kb/shared';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * reviewer-consensus 两张新表的真库 schema 断言：migration 跑完后直接查
 * information_schema / pg_constraint，逐字核对 Design §2 SQL 落库结果。
 * 本文件不需要 Nest app，只留 DataSource。
 */
d('reviewer-consensus schema（真库）', () => {
  let tmp: string;
  let ds: DataSource;

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-reviewer-consensus-'));
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;   // 本任务不碰 svn，绝不写真实 products/
    process.env.KB_MASTER_KEY = Buffer.alloc(32, 11).toString('base64');
    process.env.KB_SESSION_SECRET ||= 'it-secret';
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();
  }, 180_000);

  afterAll(async () => {
    await ds?.destroy();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('review_verdicts 列与类型', async () => {
    const cols = (await ds.query(
      `SELECT column_name, data_type, character_maximum_length FROM information_schema.columns
       WHERE table_name='review_verdicts' ORDER BY column_name`,
    )) as Array<{ column_name: string; data_type: string; character_maximum_length: number | null }>;
    const byName = new Map(cols.map((c) => [c.column_name, c]));
    expect([...byName.keys()].sort()).toEqual(['created_at', 'id', 'review_id', 'user_id', 'verdict']);
    expect(byName.get('verdict')).toMatchObject({ data_type: 'character varying', character_maximum_length: 16 });
    expect(byName.get('created_at')?.data_type).toBe('timestamp with time zone');
  });
  it('唯一约束存在；外键级联 review_id→reviews CASCADE、user_id→users NO ACTION', async () => {
    const cons = (await ds.query(
      `SELECT conname, confdeltype FROM pg_constraint WHERE conrelid='review_verdicts'::regclass AND contype='f'`,
    )) as Array<{ conname: string; confdeltype: string }>;
    expect(cons.map((c) => c.confdeltype).sort()).toEqual(['a', 'c']);
    const all = (await ds.query(
      `SELECT conname FROM pg_constraint WHERE conrelid='review_verdicts'::regclass`,
    )) as Array<{ conname: string }>;
    expect(all.map((c) => c.conname)).toContain('ux_review_verdicts_review_user');
  });
  it('CHECK 含 approved/rejected；links 表 owns_subscription 默认 true', async () => {
    const checks = (await ds.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='review_verdicts'::regclass AND contype='c'`,
    )) as Array<{ def: string }>;
    const defs = checks.map((c) => c.def).join('\n');
    expect(defs).toContain('approved');
    expect(defs).toContain('rejected');
    const owns = (await ds.query(
      `SELECT column_default FROM information_schema.columns
       WHERE table_name='reviewer_subscription_links' AND column_name='owns_subscription'`,
    )) as Array<{ column_default: string }>;
    expect(owns[0]?.column_default).toContain('true');
  });
});
