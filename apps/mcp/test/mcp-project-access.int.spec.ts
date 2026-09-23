import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig } from '@kb/shared';
import { writeAudit, type CliRunner } from '@kb/kb-core';
import type { CodegraphQueryClient } from '@kb/codegraph-client';
import type { SvnClient } from '@kb/svn-client';
import { registerTools } from '../src/tools/register';
import type { ToolDeps } from '../src/tools/types';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * MCP 面项目名单拦截集成用例（group-project-access Task 8）：真 kb_test 库 + InMemoryTransport 直连。
 * - 夹具：产品 it-mpa-p；项目 it-mpa-vis（u1 在名单）/ it-mpa-hid（不在任何名单，仅 admin 可见）；
 *   用户 it-mpa-u1（role=user）/ it-mpa-admin（role=admin）；名单行 (vis, u1)。
 * - 本 spec 不触达检索/diff 的成功路径：cg/svn/run 全 fake，只需兜底不抛。
 * - 隔离：夹具 slug 前缀 it-mpa-*，beforeAll 先清残留、afterAll 删本 spec 全部夹具
 *   （项目行级联 sync_events/commits/project_user_access；用户行级联名单行），不清他人数据。
 */

const PRODUCT_SLUG = 'it-mpa-p';
const VIS_SLUG = 'it-mpa-vis';
const HID_SLUG = 'it-mpa-hid';

/** fake 检索面：恒返回一条命中（admin 直连 hid 的检索路不抛即可，命中内容不作断言） */
const fakeCg = {
  query: async () => [{ name: 'fakeSym', kind: 'function', path: 'a/b.c', line: 1 }],
  callers: async () => [],
  callees: async () => [],
  impact: async () => [],
} as unknown as CodegraphQueryClient;

/** fake svn：本 spec 不触达 diff 成功路径，兜底不抛 */
const fakeSvn = {
  diff: async () => '',
} as unknown as SvnClient;

/** fake CliRunner：三工具均不应触达，触发即失败 */
const fakeRun: CliRunner = async () => {
  throw new Error('本测试不允许触达 CliRunner');
};

let ds: DataSource;
let deps: ToolDeps;
let u1Id = 0;
let adminId = 0;
let visId = 0;

/** 每用例独立 server/client（ctx 不同即身份不同；用例结束各自 close） */
async function makeClient(ctx: { userId: number; role: string }) {
  const server = new McpServer({ name: 'kb-mcp-pa-test', version: '0.0.0' });
  registerTools(server, deps, ctx);
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: 'vitest-client', version: '0.0.0' });
  await client.connect(c);
  return { client, server };
}

d('MCP 面项目名单拦截（集成，kb_test + InMemoryTransport）', () => {
  // 夹具临时目录放 beforeAll（vitest 2.1.9 跳过套件的 describe 体仍执行——不留 /tmp 孤儿）
  let tmp = '';
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-mcp-pa-'));
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp;
    const cfg = loadPlatformConfig(process.cwd());
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    // —— 先清本前缀残留（上次中断的夹具），保证幂等 ——
    await ds.query(
      `DELETE FROM projects WHERE product_id = (SELECT id FROM products WHERE slug = $1)`,
      [PRODUCT_SLUG],
    );
    await ds.query(`DELETE FROM products WHERE slug = $1`, [PRODUCT_SLUG]);
    await ds.query(`DELETE FROM users WHERE username IN ($1, $2)`, ['it-mpa-u1', 'it-mpa-admin']);

    // —— 夹具：产品 + 两个项目（index_status=ready；无需 sync_events/commits 行）——
    await ds.query(`INSERT INTO products (slug, name) VALUES ($1, '名单拦截测试产品')`, [PRODUCT_SLUG]);
    for (const slug of [VIS_SLUG, HID_SLUG]) {
      await ds.query(
        `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
         SELECT id, $2, '名单拦截夹具', 'file:///svn/it-mpa/trunk', 'ready', 'ready'
         FROM products WHERE slug = $1`,
        [PRODUCT_SLUG, slug],
      );
    }
    visId = (await ds.query(
      `SELECT p.id FROM projects p JOIN products pr ON pr.id = p.product_id WHERE pr.slug = $1 AND p.slug = $2`,
      [PRODUCT_SLUG, VIS_SLUG],
    ))[0].id;

    // —— 用户 + 名单行（u1 只在 vis 名单；admin 无名单行——admin 短路在前）——
    await ds.query(
      `INSERT INTO users (username, password_hash, role) VALUES ($1, 'it-mpa-not-a-real-hash', 'user'), ($2, 'it-mpa-not-a-real-hash', 'admin')`,
      ['it-mpa-u1', 'it-mpa-admin'],
    );
    u1Id = (await ds.query(`SELECT id FROM users WHERE username = $1`, ['it-mpa-u1']))[0].id;
    adminId = (await ds.query(`SELECT id FROM users WHERE username = $1`, ['it-mpa-admin']))[0].id;
    await ds.query(`INSERT INTO project_user_access (project_id, user_id) VALUES ($1, $2)`, [visId, u1Id]);

    // —— deps（fake cg/svn/run；审计走真 writeAudit，落行随项目夹具级联删除）——
    deps = {
      ds,
      cg: fakeCg,
      svn: fakeSvn,
      cfg,
      run: fakeRun,
      audit: async (projectId, status, detail) => {
        try {
          await writeAudit(ds, projectId, 'mcp', status, detail);
        } catch (e) {
          console.warn(`[mcp-pa] 项目 ${projectId} 审计未写入：${e instanceof Error ? e.message : String(e)}`);
        }
      },
    };
  }, 120_000);

  afterAll(async () => {
    // 只清本 spec 夹具：项目行级联 sync_events（含 admin 直连 hid 留下的 kind='mcp' 审计行），
    // 用户行级联 project_user_access；产品行最后删（projects → products 是 RESTRICT）
    await ds?.query(
      `DELETE FROM projects WHERE product_id = (SELECT id FROM products WHERE slug = $1)`,
      [PRODUCT_SLUG],
    ).catch(() => undefined);
    await ds?.query(`DELETE FROM products WHERE slug = $1`, [PRODUCT_SLUG]).catch(() => undefined);
    await ds?.query(`DELETE FROM users WHERE username IN ($1, $2)`, ['it-mpa-u1', 'it-mpa-admin']).catch(() => undefined);
    await ds?.destroy().catch(() => undefined);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it('kb_projects：user 只回名单命中项目（total 收窄）；admin 全量', async () => {
    const { client: c1, server: s1 } = await makeClient({ userId: u1Id, role: 'user' });
    const r1 = (await c1.callTool({ name: 'kb_projects', arguments: {} })) as {
      isError?: boolean; structuredContent: { total: number; projects: Array<{ project: string }> };
    };
    expect(r1.isError).not.toBe(true);
    expect(r1.structuredContent.total).toBe(1);
    expect(r1.structuredContent.projects.map((p) => p.project)).toEqual(['it-mpa-p/it-mpa-vis']);
    await c1.close(); await s1.close();

    const { client: c2, server: s2 } = await makeClient({ userId: adminId, role: 'admin' });
    const r2 = (await c2.callTool({ name: 'kb_projects', arguments: {} })) as { structuredContent: { total: number } };
    expect(r2.structuredContent.total).toBeGreaterThanOrEqual(2);
    await c2.close(); await s2.close();
  });

  it('kb_explore 未授权项目：isError 且与「项目不存在」同文本，availableProjects 不泄露隐藏项目', async () => {
    const { client, server } = await makeClient({ userId: u1Id, role: 'user' });
    const r = (await client.callTool({
      name: 'kb_explore',
      arguments: { project: 'it-mpa-p/it-mpa-hid', mode: 'symbol', query: 'x' },
    })) as { isError?: boolean; content: Array<{ text: string }>; structuredContent: { availableProjects: string[] } };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('项目不存在');
    expect(r.structuredContent.availableProjects).toEqual(['it-mpa-p/it-mpa-vis']);
    await client.close(); await server.close();
  });

  it('kb_svn_history 未授权项目：isError 同文本（log 动作），availableProjects 只含可访问项目', async () => {
    const { client, server } = await makeClient({ userId: u1Id, role: 'user' });
    const r = (await client.callTool({
      name: 'kb_svn_history', arguments: { project: 'it-mpa-p/it-mpa-hid', action: 'log', limit: 5 },
    })) as { isError?: boolean; content: Array<{ text: string }>; structuredContent: { availableProjects: string[] } };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('项目不存在');
    expect(r.structuredContent.availableProjects).toEqual(['it-mpa-p/it-mpa-vis']);
    await client.close(); await server.close();
  });

  it('kb_svn_history 真不存在引用：与未授权路径输出不可区分（availableProjects 同为过滤后清单）', async () => {
    const { client, server } = await makeClient({ userId: u1Id, role: 'user' });
    const r = (await client.callTool({
      name: 'kb_svn_history', arguments: { project: 'it-mpa-p/nope', action: 'log', limit: 5 },
    })) as { isError?: boolean; content: Array<{ text: string }>; structuredContent: { availableProjects: string[] } };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('项目不存在');
    expect(r.structuredContent.availableProjects).toEqual(['it-mpa-p/it-mpa-vis']);
    await client.close(); await server.close();
  });

  it('kb_explore 真不存在的项目：同样 isError「项目不存在」（与未授权不可区分）', async () => {
    const { client, server } = await makeClient({ userId: u1Id, role: 'user' });
    const r = (await client.callTool({
      name: 'kb_explore', arguments: { project: 'it-mpa-p/nope', mode: 'symbol', query: 'x' },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('项目不存在');
    await client.close(); await server.close();
  });

  it('admin 短路：kb_explore 直连任意项目不做名单判定（canAccess 内短路，索引未就绪提示照常）', async () => {
    const { client, server } = await makeClient({ userId: adminId, role: 'admin' });
    const r = (await client.callTool({
      name: 'kb_explore', arguments: { project: 'it-mpa-p/it-mpa-hid', mode: 'symbol', query: 'x' },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    // admin 越过名单；hid 项目 index_status 未就绪时的提示是「索引未就绪」而非「项目不存在」
    expect(r.content[0].text).not.toContain('项目不存在');
    await client.close(); await server.close();
  });
});
