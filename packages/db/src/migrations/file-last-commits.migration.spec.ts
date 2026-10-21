import { describe, expect, it, vi } from 'vitest';
import { migrations } from '../data-source';
import { FileLastCommits1760000000015 } from './1760000000015-FileLastCommits';

describe('迁移 1760000000015-FileLastCommits', () => {
  it('up 建表：外键级联、revision 非空、主键 (project_id, path)', async () => {
    const q = { query: vi.fn(async () => undefined) };
    await new FileLastCommits1760000000015().up(q as never);
    const sql = String(q.query.mock.calls[0][0]);

    expect(sql).toMatch(/CREATE TABLE file_last_commits/);
    expect(sql).toMatch(/project_id INTEGER NOT NULL REFERENCES projects\(id\) ON DELETE CASCADE/);
    expect(sql).toMatch(/path TEXT NOT NULL/);
    expect(sql).toMatch(/revision INTEGER NOT NULL/);
    expect(sql).toMatch(/PRIMARY KEY \(project_id, path\)/);
  });

  it('down 幂等删表', async () => {
    const q = { query: vi.fn(async () => undefined) };
    await new FileLastCommits1760000000015().down(q as never);
    expect(String(q.query.mock.calls[0][0])).toMatch(/DROP TABLE IF EXISTS file_last_commits/);
  });

  it('迁移已注册到全局 migrations 数组', () => {
    expect(migrations).toContain(FileLastCommits1760000000015);
  });
});
