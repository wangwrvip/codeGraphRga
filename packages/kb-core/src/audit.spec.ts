import { describe, expect, it, vi, type Mock } from 'vitest';
import type { DataSource } from 'typeorm';
import { writeAudit } from './audit';

/**
 * writeAudit 的审计面用例（fake ds，不连真库）：writeAudit 的全部副作用就是一次
 * INSERT 参数组，逐参断言即可。'qa'/'mcp' 是本 change 的**唯一行为扩展**
 * （kind 联合追加，ai-qa-and-mcp T2）——新 kind 必须被 TypeScript 接受且按原样落参。
 */

/** fake ds：只记录 query 调用，返回空行集 */
function makeDs(): { ds: DataSource; query: Mock } {
  const query: Mock = vi.fn(async () => []);
  return { ds: { query } as unknown as DataSource, query };
}

describe('writeAudit：sync_events 审计写入', () => {
  it("新 kind 'qa' 被接受：kind='qa' 落 INSERT 第 2 参", async () => {
    const { ds, query } = makeDs();

    await writeAudit(ds, 7, 'qa', 'ok', { step: 'extract' });

    expect(query).toHaveBeenCalledWith(
      'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
      [7, 'qa', 'ok', JSON.stringify({ step: 'extract' })],
    );
  });

  it("新 kind 'mcp' 被接受：kind='mcp' 落 INSERT 第 2 参", async () => {
    const { ds, query } = makeDs();

    await writeAudit(ds, 7, 'mcp', 'info', { tool: 'kb_explore' });

    expect(query).toHaveBeenCalledWith(
      'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
      [7, 'mcp', 'info', JSON.stringify({ tool: 'kb_explore' })],
    );
  });

  it('detail 序列化为 JSON 字符串落第 4 参（不落对象、不落明文之外的结构）', async () => {
    const { ds, query } = makeDs();
    const detail = { tool: 'kb_svn_history', args: { rev: 4156 }, nested: { ok: true } };

    await writeAudit(ds, 7, 'mcp', 'ok', detail);

    const params = query.mock.calls[0][1] as unknown[];
    expect(typeof params[3]).toBe('string');
    expect(params[3]).toBe(JSON.stringify(detail));
  });

  it("projectId=null 被接受：平台级审计（kind='user-admin'）落 NULL 行", async () => {
    const { ds, query } = makeDs();

    await writeAudit(ds, null, 'user-admin', 'ok', { action: 'create', targetUserId: 3, username: 'a', role: 'user' });

    expect(query).toHaveBeenCalledWith(
      'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
      [null, 'user-admin', 'ok', JSON.stringify({ action: 'create', targetUserId: 3, username: 'a', role: 'user' })],
    );
  });
});
