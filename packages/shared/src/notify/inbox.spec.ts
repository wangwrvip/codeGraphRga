import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeInbox, writeInboxToAdmins } from './inbox';

/**
 * 站内信写入面单测（不连库）：只钉「发出的 SQL 与参数」——生产路径上 api 与 worker
 * 共用这一份实现，故这里就是写入语义的唯一防线。
 */
function fakeExecutor(results: unknown[][] = [[{ id: 42 }]]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    executor: {
      async query(sql: string, params: unknown[] = []): Promise<unknown[]> {
        calls.push({ sql, params });
        return results[calls.length - 1] ?? [];
      },
    },
  };
}

describe('writeInbox：站内信单条写入', () => {
  it('参数化 INSERT（顺序为 user_id/project_id/title/body/link/level），返回 RETURNING id', async () => {
    const { executor, calls } = fakeExecutor([[{ id: 42 }]]);
    const id = await writeInbox(executor, 7, 3, '标题', '正文', '/review/1', 'alert');

    expect(id).toBe(42);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/INSERT INTO notifications \(user_id, project_id, title, body, link, level\)/);
    expect(calls[0].sql).toContain('RETURNING id');
    expect(calls[0].params).toEqual([7, 3, '标题', '正文', '/review/1', 'alert']);
  });

  it('level 省略时默认 info；projectId/link 允许 null（未配渠道的项目级通知）', async () => {
    const { executor, calls } = fakeExecutor([[{ id: 1 }]]);
    await writeInbox(executor, 7, null, 't', 'b', null);
    expect(calls[0].params).toEqual([7, null, 't', 'b', null, 'info']);
  });

  it('防御性截断（照 watch 内联 INSERT 的口径）：title 200 / body 1000 / link 512，避免超列长导致写入失败', async () => {
    const { executor, calls } = fakeExecutor([[{ id: 1 }]]);
    await writeInbox(executor, 1, 1, 'T'.repeat(500), 'B'.repeat(5000), '/' + 'x'.repeat(600));

    const [, , title, body, link] = calls[0].params as [number, number, string, string, string];
    expect(title).toHaveLength(200);
    expect(body).toHaveLength(1000);
    expect(link).toHaveLength(512);
    // 截断是「按上限切」而不是整段丢弃：前缀必须保留
    expect(title.startsWith('TTT')).toBe(true);
    expect(body.startsWith('BBB')).toBe(true);
  });

  it('边界值不截断（恰好等于上限）', async () => {
    const { executor, calls } = fakeExecutor([[{ id: 1 }]]);
    await writeInbox(executor, 1, 1, 'T'.repeat(200), 'B'.repeat(1000), 'x'.repeat(512));
    const [, , title, body, link] = calls[0].params as [number, number, string, string, string];
    expect(title).toHaveLength(200);
    expect(body).toHaveLength(1000);
    expect(link).toHaveLength(512);
  });
});

describe('writeInboxToAdmins：广播给全部管理员', () => {
  it('INSERT … SELECT 按 role=admin 展开，返回写入行数，参数顺序为 project_id/title/body/link/level/resend_payload', async () => {
    const { executor, calls } = fakeExecutor([[{ id: 1 }, { id: 2 }, { id: 3 }]]);
    const n = await writeInboxToAdmins(executor, 5, '广播', '正文', '/projects/5', 'alert');

    expect(n).toBe(3);
    expect(calls[0].sql).toMatch(/INSERT INTO notifications/);
    expect(calls[0].sql).toContain("FROM users WHERE role = 'admin'");
    expect(calls[0].params).toEqual([5, '广播', '正文', '/projects/5', 'alert', null]);
  });

  it('传入重发载荷时序列化成 JSON 写入 resend_payload', async () => {
    const { executor, calls } = fakeExecutor([[{ id: 1 }]]);
    const payload = { kind: 'email' as const, address: 'a@b.c', title: 't', body: 'b', url: 'http://x/reviews/1?token=kbr_x' };
    await writeInboxToAdmins(executor, 5, '广播', '正文', null, 'info', payload);

    expect(String(calls[0].sql)).toContain('resend_payload');
    expect(calls[0].params[5]).toBe(JSON.stringify(payload));
  });

  it('同样做防御性截断', async () => {
    const { executor, calls } = fakeExecutor([[{ id: 1 }]]);
    await writeInboxToAdmins(executor, null, 'T'.repeat(500), 'B'.repeat(5000), null);
    const [, title, body] = calls[0].params as [number, string, string];
    expect(title).toHaveLength(200);
    expect(body).toHaveLength(1000);
  });
});

describe('归口纪律：写入面不反向依赖 @kb/db', () => {
  it('inbox.ts 不 import @kb/db（只接收最小查询接口，api 与 worker 都能用）', () => {
    const src = readFileSync(join(__dirname, 'inbox.ts'), 'utf8');
    // 按 import 语句判（注释里提到该包名不算依赖）
    expect(src).not.toMatch(/from\s+['"]@kb\/db['"]/);
    expect(src).not.toMatch(/require\(\s*['"]@kb\/db['"]\s*\)/);
  });
});
