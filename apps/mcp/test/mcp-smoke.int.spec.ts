import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig } from '@kb/shared';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { spawnCliRunner, writeAudit } from '@kb/kb-core';
import { SvnClient } from '@kb/svn-client';
import { registerTools } from '../src/tools/register';
import type { ToolDeps } from '../src/tools/types';

/**
 * MCP 三工具真实冒烟（T14）：真 DB（dev 库 kb，.env KB_PG_*）+ 真 workdir（products/surveillance/fgv100）+
 * 真 CodegraphQueryClient / 真 SvnClient / 真 CliRunner，三工具各一发（InMemoryTransport 直连，无 HTTP 面）。
 * - 判门同 qa-smoke 唯一形态：cfg 走 loadPlatformConfig + describe.skipIf(!RUN)；
 *   RUN = KB_IT=1 + fgv100 ready（一次 DB 查询；MCP 工具不用 LLM，故不要求 LLM 三元组）；
 * - 写面 = 仅 kind='mcp' 审计（main.ts 同款装配）：products/ 只读、经 codegraph CLI 只读查询、
 *   零其他写；跑前记录 dev sync_events kind='mcp' 计数供用例 5 delta 断言；
 * - 审计行是 dev 审计留痕，冒烟不删（与「夹具自身清理」的 qa_* 业务行不同）；
 * - 任何 skip 必须输出可见原因（判门求值证据用例永久执行，杜绝静默跳过）。
 */

const cfg = loadPlatformConfig(process.cwd());

/** —— 判门求值（模块加载期一次 DB 查询；连接失败按未就绪处理并留可见原因）—— */
const gate = {
  dbOk: false,
  dbError: '',
  fgvFound: false,
  indexStatus: '',
  fgvId: 0,
  reasons: [] as string[],
};
let ds: DataSource | null = null;
try {
  ds = createDataSource(cfg.pg);
  await ds.initialize();
  gate.dbOk = true;
  const rows = (await ds.query(
    `SELECT p.id, p.index_status FROM projects p JOIN products pr ON pr.id = p.product_id
     WHERE pr.slug = 'surveillance' AND p.slug = 'fgv100'`,
  )) as Array<{ id: number; index_status: string }>;
  gate.fgvFound = rows.length === 1;
  gate.fgvId = gate.fgvFound ? Number(rows[0].id) : 0;
  gate.indexStatus = gate.fgvFound ? String(rows[0].index_status) : '(项目行不存在)';
} catch (e) {
  gate.dbError = String((e as Error)?.message ?? e).slice(0, 200);
}

const fgvReady = gate.fgvFound && gate.indexStatus === 'ready';
const RUN = process.env.KB_IT === '1' && fgvReady;

if (process.env.KB_IT !== '1') gate.reasons.push('KB_IT != 1（集成用例未启用）');
if (!gate.dbOk) gate.reasons.push(`dev 库连接失败：${gate.dbError}`);
else if (!gate.fgvFound) gate.reasons.push('dev 库无 surveillance/fgv100 项目行');
else if (!fgvReady) gate.reasons.push(`fgv100 index_status=${gate.indexStatus}（需 ready）`);

/** 不运行就立刻释放连接（skip 的 describe 的 afterAll 不会执行） */
if (!RUN) await ds?.destroy().catch(() => undefined);
const d = describe.skipIf(!RUN);

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return client.callTool({ name, arguments: args }) as Promise<CallToolResult>;
}

function structuredOf(result: CallToolResult): Record<string, unknown> {
  if (!result.structuredContent) throw new Error('工具未返回 structuredContent');
  return result.structuredContent;
}

// —— 判门求值证据（永久执行，不在 skipIf 内）：skip 与否都有可见输出 ——
describe('mcp-smoke 判门求值（环境证据）', () => {
  it('输出判门结果与 skip 原因（杜绝静默跳过）', () => {
    console.log(
      '[mcp-smoke 判门]',
      JSON.stringify({
        KB_IT: process.env.KB_IT ?? '(未设)',
        dbOk: gate.dbOk,
        dbError: gate.dbError || null,
        fgvFound: gate.fgvFound,
        indexStatus: gate.indexStatus,
        fgvId: gate.fgvId,
        fgvReady,
        RUN,
        skipReasons: gate.reasons,
      }),
    );
    expect(RUN).toBe(process.env.KB_IT === '1' && fgvReady);
    expect(gate.reasons.length === 0).toBe(RUN);
  });
});

d('MCP 三工具真实冒烟（真 DB + 真 workdir，dev 库 kb）', () => {
  const liveDs = ds as DataSource;
  let client: Client;
  let server: McpServer;
  let userId = 0;
  const maxRevOf = { commits: 0 };
  /** kind='mcp' 审计 delta 基线（用例 5 断言） */
  let baselineMcpAudits = 0;
  let afterExploreAudits = 0;
  let afterLogAudits = 0;

  const mcpAuditCount = async (): Promise<number> => {
    const rows = (await liveDs.query(`SELECT count(*)::int AS n FROM sync_events WHERE project_id = $1 AND kind = 'mcp'`, [
      gate.fgvId,
    ])) as Array<{ n: number }>;
    return Number(rows[0].n);
  };

  beforeAll(async () => {
    // 防呆：冒烟绝不指向 kb_test（判门若因上游 env 泄漏查不到 fgv100 会先 skip）
    expect(cfg.pg.database).not.toBe('kb_test');
    const userRows = (await liveDs.query(`SELECT id FROM users ORDER BY id ASC LIMIT 1`)) as Array<{ id: number }>;
    userId = Number(userRows[0].id);
    baselineMcpAudits = await mcpAuditCount();
    const revRows = (await liveDs.query(`SELECT max(revision) AS m FROM commits WHERE project_id = $1`, [gate.fgvId])) as Array<{ m: number | null }>;
    maxRevOf.commits = Number(revRows[0].m ?? 0);

    // —— 真 deps（main.ts 同款装配：真检索客户端 / 真 svn / 真 CLI / 真审计写面）——
    const deps: ToolDeps = {
      ds: liveDs,
      cg: new CodegraphQueryClient(),
      svn: new SvnClient(),
      cfg,
      run: spawnCliRunner(),
      audit: async (projectId, status, detail) => {
        try {
          await writeAudit(liveDs, projectId, 'mcp', status, detail);
        } catch (e) {
          console.warn(`[mcp-smoke] 项目 ${projectId} 审计未写入：${e instanceof Error ? e.message : String(e)}`);
        }
      },
    };
    server = new McpServer({ name: 'kb-mcp-smoke', version: '0.0.0' });
    registerTools(server, deps, { userId, role: 'admin' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'mcp-smoke-client', version: '0.0.0' });
    await client.connect(clientTransport);
  }, 120_000);

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    await server?.close().catch(() => undefined);
    await liveDs?.destroy().catch(() => undefined);
  });

  it('用例1 kb_projects → 含 surveillance/fgv100 行（indexStatus=ready）', async () => {
    const r = await call(client, 'kb_projects', {});
    expect(r.isError).toBeFalsy();
    const projects = structuredOf(r).projects as Array<Record<string, unknown>>;
    const fgv = projects.find((p) => p.project === 'surveillance/fgv100');
    expect(fgv).toBeTruthy();
    expect(fgv).toMatchObject({ project: 'surveillance/fgv100', indexStatus: 'ready' });
    console.log('[mcp-smoke 用例1] fgv100 行：', JSON.stringify(fgv));
  }, 180_000);

  it('用例2 kb_explore project=surveillance/fgv100 mode=symbol query=picStore_DISK → hits 非空、url 可解析', async () => {
    const r = await call(client, 'kb_explore', { project: 'surveillance/fgv100', mode: 'symbol', query: 'picStore_DISK' });
    expect(r.isError).toBeFalsy();
    const s = structuredOf(r);
    expect(s.projectId).toBe(gate.fgvId);
    const hits = s.hits as Array<Record<string, unknown>>;
    expect(hits.length).toBeGreaterThan(0);
    const hit = hits.find((h) => h.name === 'picStore_DISK') ?? hits[0];
    // url 可解析：/browse/<产品>/<项目>/<路径>#L<行号>，路径可解码、行号为正
    const m = /^\/browse\/surveillance\/fgv100\/(.+)#L(\d+)$/.exec(String(hit.url));
    expect(m).toBeTruthy();
    const filePath = decodeURIComponent(m?.[1] ?? '');
    expect(filePath.length).toBeGreaterThan(0);
    expect(Number(m?.[2])).toBeGreaterThan(0);
    console.log('[mcp-smoke 用例2] 命中：', JSON.stringify({ name: hit.name, kind: hit.kind, path: hit.path, line: hit.line, url: hit.url }));
    afterExploreAudits = await mcpAuditCount();
    expect(afterExploreAudits).toBe(baselineMcpAudits + 1); // kb_explore 恰 +1 行 kind='mcp'
  }, 180_000);

  it('用例3 kb_svn_history action=log limit=3 → 恰 3 行、字段齐全（commits 缓存真读）', async () => {
    const r = await call(client, 'kb_svn_history', { project: 'surveillance/fgv100', action: 'log', limit: 3 });
    expect(r.isError).toBeFalsy();
    const s = structuredOf(r);
    const items = s.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(3);
    expect(s.total).toBeGreaterThanOrEqual(3);
    for (const item of items) {
      expect(Number(item.revision)).toBeGreaterThan(0);
      expect(String(item.author).length).toBeGreaterThan(0);
      expect(typeof item.commitDate).toBe('string');
      expect(typeof item.message).toBe('string');
      expect(Number(item.changedCount)).toBeGreaterThanOrEqual(0);
    }
    console.log('[mcp-smoke 用例3] 首行：', JSON.stringify(items[0]));
    afterLogAudits = await mcpAuditCount();
    expect(afterLogAudits).toBe(baselineMcpAudits + 2); // log 也恰 +1（累计 +2）
  }, 180_000);

  it('用例4 kb_svn_history action=diff rev=<commits 最新 revision> → unified diff 文本非空（svn URL 真连）', async () => {
    expect(maxRevOf.commits).toBeGreaterThan(1); // commits 缓存里确有可 diff 的 revision
    const r = await call(client, 'kb_svn_history', { project: 'surveillance/fgv100', action: 'diff', rev: maxRevOf.commits });
    expect(r.isError).toBeFalsy();
    const s = structuredOf(r);
    expect(s.from).toBe(maxRevOf.commits - 1);
    expect(s.to).toBe(maxRevOf.commits);
    expect(Number(s.files)).toBeGreaterThanOrEqual(1);
    const text = String((r.content?.[0] as { text: string }).text);
    expect(text.length).toBeGreaterThan(0);
    // 摊平形态（svnDiffParsed → flattenDiff）：`Index: <路径>` + hunk 头 `@@` + ' '/'+'/'-' 行，
    // 不含 svn 原始输出的 ---/+++ 文件头（run1 实测）；含 ≥1 行变更行即真 unified diff
    expect(text).toMatch(/^Index: /m);
    expect(text).toContain('@@ ');
    expect(text).toMatch(/^\+[^\n]/m);
    console.log('[mcp-smoke 用例4] diff r' + s.from + ':r' + s.to + ' files=' + s.files + ' chars=' + text.length + '，首行：', text.split('\n')[0]);
  }, 300_000);

  it('用例5 审计：explore/history 后 sync_events 新增 2 行 kind=mcp（diff 再 +1）；detail 白名单 {tool,user_id,ms}', async () => {
    // 简报口径：explore(+1) 与 history log(+1) 后恰 +2（用例 2/3 已各自即时记录）
    expect(afterExploreAudits - baselineMcpAudits).toBe(1);
    expect(afterLogAudits - baselineMcpAudits).toBe(2);
    // 用例 4 的 diff 成功调用再 +1；kb_projects（用例 1）不写审计
    const now = await mcpAuditCount();
    expect(now - baselineMcpAudits).toBe(3);

    const rows = (await liveDs.query(
      `SELECT status, detail FROM sync_events WHERE project_id = $1 AND kind = 'mcp' ORDER BY id DESC LIMIT 3`,
      [gate.fgvId],
    )) as Array<{ status: string; detail: Record<string, unknown> }>;
    for (const row of rows) {
      expect(row.status).toBe('ok');
      expect(Object.keys(row.detail).sort()).toEqual(['ms', 'tool', 'user_id']);
      expect(String(row.detail.user_id)).toBe(String(userId));
      expect(Number(row.detail.ms)).toBeGreaterThanOrEqual(0);
    }
    console.log('[mcp-smoke 用例5] 审计 delta：baseline=' + baselineMcpAudits + ' → explore+' + (afterExploreAudits - baselineMcpAudits) + ' → log+' + (afterLogAudits - baselineMcpAudits) + ' → 总+' + (now - baselineMcpAudits) + '（diff），tools=' + rows.map((r) => r.detail.tool).join(','));
  }, 60_000);
});
