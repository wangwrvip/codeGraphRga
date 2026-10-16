import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
// node:sqlite 在 vite 下被误解析为 'sqlite' 包，夹具同样经 createRequire 加载（与 fts.spec.ts 同款）
const { DatabaseSync } = createRequire(__filename)('node:' + 'sqlite') as {
  DatabaseSync: new (p: string) => { exec(s: string): void; close(): void };
};
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { DataSource } from 'typeorm';
import { createDataSource } from '@kb/db';
import { loadPlatformConfig, type PlatformConfig } from '@kb/shared';
import { SvnUnreachableError, writeAudit, type CliRunner } from '@kb/kb-core';
import type { CodegraphQueryClient } from '@kb/codegraph-client';
import type { SvnClient } from '@kb/svn-client';
import { registerTools } from '../src/tools/register';
import type { ToolDeps } from '../src/tools/types';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

/**
 * MCP 三工具集成用例（T12）：真 kb_test 库 + InMemoryTransport 直连（registerTools → Client）。
 * - fake CodegraphQueryClient / fake SvnClient / fake CliRunner 注入 deps（绝不让子进程外溢）；
 * - 项目夹具的 workdir 指向临时目录，内含假 .codegraph/codegraph.db（FTS5 最小表），mode=full 走真检索代码；
 * - 审计走真 writeAudit（kind='mcp'），断言 sync_events 落行（detail 白名单）；
 * - 隔离：夹具项目 slug 前缀 it-proj*，afterAll 删本 spec 创建的项目行（commits/sync_events 级联删除），
 *   不清他人数据；'surveillance' 产品行为共享行，只插不清。
 */

const PRODUCT_SLUG = 'surveillance';
const PROJ_SLUG = 'it-proj';
const PROJ_INDEXING_SLUG = 'it-proj-indexing';
const PROJECT_REF = `${PRODUCT_SLUG}/${PROJ_SLUG}`;
const WEB_BASE = 'https://kb.example.com';

const SYMBOL_HIT = {
  name: 'picStore_DISK', kind: 'function', path: 'libStore/StorePicMgr.c', line: 513,
  endLine: 520, language: 'c', score: 3,
};

/** fake 检索面：query 恒返回一条命中；callers/callees/impact 固定（kb_explore 的 refs/impact 路） */
const fakeCg = {
  query: async () => [SYMBOL_HIT],
  callers: async () => [{ name: 'picStoreFromFile', kind: 'function', path: 'libStore/StorePicMgr.c', line: 583 }],
  callees: async () => [{ name: 'storeInit', kind: 'function', path: 'libStore/init.c', line: 11 }],
  impact: async () => [{ name: 'picStoreFromFile', kind: 'function', path: 'libStore/StorePicMgr.c', line: 583 }],
} as unknown as CodegraphQueryClient;

/** fake svn：diff 返回可替换的 unified diff 文本；抛错用例翻转 failMode */
const fakeSvnState = { stdout: '', failMode: false };
const fakeSvn = {
  diff: async () => {
    if (fakeSvnState.failMode) throw new Error('svn: E170013: 无法连接（模拟网络故障）');
    return fakeSvnState.stdout;
  },
} as unknown as SvnClient;

/** fake CliRunner：三工具均不应触达（codegraph node 是 QA 面专用），触发即失败 */
const fakeRun: CliRunner = async () => {
  throw new Error('本测试不允许触达 CliRunner');
};

let ds: DataSource;
let client: Client;
let server: McpServer;
let projId = 0;
let projIndexingId = 0;
/** cfg：真配置 + webBaseUrl 覆盖（absoluteUrl 拼接断言用），productsRoot 由 env 指向 tmp */
let testCfg: PlatformConfig;

/** 统一发工具调用并返回结果（connection 复用：用例 7 依赖同一条链路不断） */
async function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  return client.callTool({ name, arguments: args }) as Promise<CallToolResult>;
}

/** 断言有 structuredContent 并返回（TS 收窄用） */
function structuredOf(result: CallToolResult): Record<string, unknown> {
  if (!result.structuredContent) throw new Error('工具未返回 structuredContent');
  return result.structuredContent;
}

/** kind='mcp' 审计行计数（delta 断言基线） */
async function mcpAuditCount(projectId: number): Promise<number> {
  const rows = await ds.query(
    `SELECT count(*)::int AS n FROM sync_events WHERE project_id = $1 AND kind = 'mcp'`,
    [projectId],
  );
  return Number((rows as Array<{ n: number }>)[0].n);
}

d('MCP 三工具（集成，kb_test + InMemoryTransport）', () => {
  // M-1：夹具临时目录在 beforeAll 内创建（实测 vitest 2.1.9 跳过套件的 describe 体仍会执行——
  // 放 describe 体/模块顶层都会在 skipIf 跳过时留 /tmp 孤儿目录；beforeAll 跳过时不执行，才真正杜绝）。
  // afterAll 在 beforeAll 失败时仍会执行，故 rmSync 需判空。
  let tmp = '';
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'kb-mcp-t12-'));
    process.env.KB_PG_DB = 'kb_test';
    process.env.KB_PRODUCTS_ROOT = tmp; // workdirOf 运行时读 env：夹具项目的工作副本指向临时目录
    const cfg = loadPlatformConfig(process.cwd());
    testCfg = { ...cfg, webBaseUrl: WEB_BASE };
    ds = createDataSource(cfg.pg, { database: 'kb_test' });
    await ds.initialize();
    await ds.runMigrations();

    // —— 项目夹具（共享产品行只插不清；项目行 afterAll 删）——
    await ds.query(`INSERT INTO products (slug, name) VALUES ($1, '监控') ON CONFLICT DO NOTHING`, [PRODUCT_SLUG]);
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status, last_synced_rev)
       SELECT id, $2, '集成夹具项目', 'file:///svn/it-proj/trunk', 'ready', 'ready', 102
       FROM products WHERE slug = $1`,
      [PRODUCT_SLUG, PROJ_SLUG],
    );
    await ds.query(
      `INSERT INTO projects (product_id, slug, name, svn_url, status, index_status)
       SELECT id, $2, '索引中项目', 'file:///svn/it-proj-pending/trunk', 'ready', 'indexing'
       FROM products WHERE slug = $1`,
      [PRODUCT_SLUG, PROJ_INDEXING_SLUG],
    );
    projId = (await ds.query(
      `SELECT p.id FROM projects p JOIN products pr ON pr.id = p.product_id WHERE pr.slug = $1 AND p.slug = $2`,
      [PRODUCT_SLUG, PROJ_SLUG],
    ))[0].id;
    projIndexingId = (await ds.query(
      `SELECT p.id FROM projects p JOIN products pr ON pr.id = p.product_id WHERE pr.slug = $1 AND p.slug = $2`,
      [PRODUCT_SLUG, PROJ_INDEXING_SLUG],
    ))[0].id;

    // —— commits 2 行 + svn 同步成功审计 1 行（log 的 asOf 证据）——
    await ds.query(
      `INSERT INTO commits (project_id, revision, author, commit_date, message, changed_files) VALUES
       ($1, 101, 'tester', '2026-09-01 10:00:00+08', 'feat: 存储模块初始提交', '["libStore/init.c"]'),
       ($1, 102, 'tester', '2026-09-02 11:00:00+08', 'fix: 修复存储初始化', '["libStore/init.c","libStore/StorePicMgr.c"]')`,
      [projId],
    );
    await ds.query(`INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1, 'svn', 'ok', '{}')`, [projId]);

    // —— 假 .codegraph/codegraph.db（FTS5 最小表，mode=full 走真 searchFullText）——
    const workdir = join(tmp, PRODUCT_SLUG, PROJ_SLUG);
    mkdirSync(join(workdir, '.codegraph'), { recursive: true });
    const dbPath = join(workdir, '.codegraph', 'codegraph.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE nodes(rowid INTEGER PRIMARY KEY, name TEXT, kind TEXT, file_path TEXT, start_line INTEGER);
      CREATE VIRTUAL TABLE nodes_fts USING fts5(name, docstring, signature);
      INSERT INTO nodes(rowid, name, kind, file_path, start_line) VALUES (1, 'storeInit', 'function', 'libStore/init.c', 11);
      INSERT INTO nodes_fts(rowid, name, docstring, signature) VALUES (1, 'storeInit', '初始化，存储模块加载', '');`);
    db.close();

    // —— InMemoryTransport 直连：registerTools → server ←→ client ——
    const deps: ToolDeps = {
      ds,
      cg: fakeCg,
      svn: fakeSvn,
      cfg: testCfg,
      run: fakeRun,
      audit: async (projectId, status, detail) => {
        try {
          await writeAudit(ds, projectId, 'mcp', status, detail);
        } catch (e) {
          console.warn(`[mcp] 项目 ${projectId} 审计未写入：${e instanceof Error ? e.message : String(e)}`);
        }
      },
    };
    server = new McpServer({ name: 'kb-mcp-test', version: '0.0.0' });
    registerTools(server, deps, { userId: 1, role: 'admin' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'vitest-client', version: '0.0.0' });
    await client.connect(clientTransport);
  }, 120_000);

  afterAll(async () => {
    // 只清本 spec 创建的夹具：commits/sync_events（含 kind='mcp' 审计行）随项目行级联删除
    await ds?.query(
      `DELETE FROM projects WHERE slug IN ($1, $2) AND product_id = (SELECT id FROM products WHERE slug = $3)`,
      [PROJ_SLUG, PROJ_INDEXING_SLUG, PRODUCT_SLUG],
    ).catch(() => undefined);
    await client?.close().catch(() => undefined);
    await server?.close().catch(() => undefined);
    await ds?.destroy().catch(() => undefined);
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it('用例 1：工具清单恰好 3 个只读工具，描述中文且均标注（只读）——无任何写类/管理类工具', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['kb_explore', 'kb_projects', 'kb_svn_history']);
    for (const t of tools) {
      expect(t.description, `${t.name} 缺少描述`).toBeTruthy();
      expect(t.description).toContain('（只读）');
    }
    // 权限边界的机制断言：名字面就不可能出现写/管理语义
    for (const t of tools) {
      expect(t.name).not.toMatch(/write|create|delete|update|revoke|admin|set/);
    }
  });

  it('用例 2：kb_explore mode=symbol 命中 → hits 含 name/path/line/url（/browse 形态）与 absoluteUrl 拼接', async () => {
    const r = await call('kb_explore', { project: PROJECT_REF, mode: 'symbol', query: 'picStore' });
    expect(r.isError).toBeFalsy();
    const s = structuredOf(r);
    const hits = s.hits as Array<Record<string, unknown>>;
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      name: 'picStore_DISK',
      kind: 'function',
      path: 'libStore/StorePicMgr.c',
      line: 513,
      url: '/browse/surveillance/it-proj/libStore/StorePicMgr.c#L513',
      absoluteUrl: `${WEB_BASE}/browse/surveillance/it-proj/libStore/StorePicMgr.c#L513`,
    });
    expect(r.content?.[0]).toMatchObject({ type: 'text' });
    expect(String((r.content?.[0] as { text: string }).text)).toContain('picStore_DISK');

    // mode=full：走真 FTS5 直读（假 .codegraph/codegraph.db 夹具），不经过 fake cg
    const full = await call('kb_explore', { project: PROJECT_REF, mode: 'full', query: '初始化' });
    expect(full.isError).toBeFalsy();
    const fullHits = structuredOf(full).hits as Array<Record<string, unknown>>;
    expect(fullHits).toHaveLength(1);
    expect(fullHits[0]).toMatchObject({ name: 'storeInit', url: '/browse/surveillance/it-proj/libStore/init.c#L11' });
  });

  it('用例 3：kb_explore project=不存在/xx → isError，文本含「项目不存在」与可用项目清单', async () => {
    const r = await call('kb_explore', { project: '不存在/xx', mode: 'symbol', query: 'x' });
    expect(r.isError).toBe(true);
    const text = String((r.content?.[0] as { text: string }).text);
    expect(text).toContain('项目不存在');
    expect(text).toContain(PROJECT_REF); // 可用清单里出现夹具项目
  });

  it('用例 4：kb_explore 索引未就绪（indexing）→ isError 提示就绪状态，而非异常断连', async () => {
    const r = await call('kb_explore', { project: `${PRODUCT_SLUG}/${PROJ_INDEXING_SLUG}`, mode: 'symbol', query: 'x' });
    expect(r.isError).toBe(true);
    const text = String((r.content?.[0] as { text: string }).text);
    expect(text).toContain('未就绪');
    expect(text).toContain('indexing');
    // 连接仍可用（不 5xx 断连）：后续调用有正常应答
    const alive = await call('kb_projects', {});
    expect(alive.isError).toBeFalsy();
  });

  it('用例 5：kb_svn_history action=log → 行来自 commits 表（2 行夹具），输出含 asOf 与滞后提示', async () => {
    const r = await call('kb_svn_history', { project: PROJECT_REF, action: 'log' });
    expect(r.isError).toBeFalsy();
    const s = structuredOf(r);
    const items = s.items as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.revision)).toEqual([102, 101]); // revision DESC
    expect(items[0]).toMatchObject({ author: 'tester', message: 'fix: 修复存储初始化', changedCount: 2 });
    expect(s.total).toBe(2);
    expect(typeof s.asOf).toBe('string');
    expect(String(s.asOf)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const text = String((r.content?.[0] as { text: string }).text);
    expect(text).toContain('asOf');
    expect(text).toContain('滞后');
  });

  it('用例 6：kb_svn_history action=diff rev=102 → unified diff 文本；超长 diff（>20000）→ 截断标注', async () => {
    fakeSvnState.failMode = false;
    fakeSvnState.stdout = [
      'Index: libStore/init.c',
      '===================================================================',
      '--- libStore/init.c\t(revision 101)',
      '+++ libStore/init.c\t(revision 102)',
      '@@ -1,2 +1,3 @@',
      ' int storeInit(void) {',
      '+    return 0;',
      ' }',
    ].join('\n');
    const r = await call('kb_svn_history', { project: PROJECT_REF, action: 'diff', rev: 102 });
    expect(r.isError).toBeFalsy();
    const s = structuredOf(r);
    expect(s).toMatchObject({ from: 101, to: 102, files: 1, truncated: false });
    const text = String((r.content?.[0] as { text: string }).text);
    expect(text).toContain('Index: libStore/init.c');
    expect(text).toContain('+    return 0;');

    // 超长 diff：默认 KB_MCP_DIFF_MAX_CHARS=20000 → 截断标注出现。
    // 全部行等长（11 字符，budget.spec 的「可数固定长度行」纪律）：截断点可数，
    // 装不下的行被丢弃后余量 ≥ 标记宽度，截断标注确定出现（不碰「标记装不下退回」的边界分支）。
    fakeSvnState.stdout = [
      'Index: libStore/big.c',
      '@@ -1,40000 +1,40000 @@',
      ...Array.from({ length: 40000 }, () => `+${'x'.repeat(10)}`),
    ].join('\n');
    const big = await call('kb_svn_history', { project: PROJECT_REF, action: 'diff', rev: 102 });
    expect(big.isError).toBeFalsy();
    const bigText = String((big.content?.[0] as { text: string }).text);
    expect(bigText.length).toBeLessThanOrEqual(20000 + 100); // 预算不被越界（标记本身占位）
    expect(bigText).toContain('（已截断）');
    expect(structuredOf(big).truncated).toBe(true);
  });

  it('用例 7：svn 不可达 → isError「svn 不可达」+ error 审计；同一连接后续调用仍可用', async () => {
    fakeSvnState.failMode = true;
    const before = await mcpAuditCount(projId);
    const r = await call('kb_svn_history', { project: PROJECT_REF, action: 'diff', rev: 102 });
    expect(r.isError).toBe(true);
    const text = String((r.content?.[0] as { text: string }).text);
    expect(text).toContain('svn 不可达');
    expect(text).not.toContain('kbp_');   // 无凭据明文
    expect(text).not.toContain('E170013'); // 内层 stderr 不外泄（SvnUnreachableError 固定文案）
    // 失败也留审计：kind='mcp' status='error'，detail.error 含「svn 不可达」
    const rows = await ds.query(
      `SELECT status, detail FROM sync_events WHERE project_id = $1 AND kind = 'mcp' ORDER BY id DESC LIMIT 1`,
      [projId],
    ) as Array<{ status: string; detail: Record<string, string> }>;
    expect(rows[0].status).toBe('error');
    expect(rows[0].detail.error).toContain('svn 不可达');
    expect(await mcpAuditCount(projId)).toBe(before + 1);
    // 进程/连接不断：翻回成功态后同一条链路继续应答
    fakeSvnState.failMode = false;
    const alive = await call('kb_svn_history', { project: PROJECT_REF, action: 'log', limit: 1 });
    expect(alive.isError).toBeFalsy();
  });

  it('用例 8：kb_projects → 夹具项目行（slug/indexStatus/lastSyncedRev）', async () => {
    const r = await call('kb_projects', {});
    expect(r.isError).toBeFalsy();
    const s = structuredOf(r);
    const projects = s.projects as Array<Record<string, unknown>>;
    const mine = projects.find((p) => p.project === PROJECT_REF);
    expect(mine).toMatchObject({ project: PROJECT_REF, name: '集成夹具项目', indexStatus: 'ready', lastSyncedRev: 102 });
    const indexing = projects.find((p) => p.project === `${PRODUCT_SLUG}/${PROJ_INDEXING_SLUG}`);
    expect(indexing).toMatchObject({ indexStatus: 'indexing' });

    // project-disable：读侧只标注不隐藏（MCP 面）——停用后该项仍在清单里，且 structuredContent/文本同步标注
    expect(mine?.disabledAt).toBeNull();          // 启用中 → 映射分支一
    await ds.query(`UPDATE projects SET disabled_at = now() WHERE id = $1`, [projId]);
    try {
      const r2 = await call('kb_projects', {});
      const mine2 = (structuredOf(r2).projects as Array<Record<string, unknown>>)
        .find((p) => p.project === PROJECT_REF);
      expect(mine2).toMatchObject({ project: PROJECT_REF, indexStatus: 'ready', lastSyncedRev: 102 });  // 仍在清单、字段不变
      expect(typeof mine2?.disabledAt).toBe('string');                                                    // 映射分支二：非空 ISO
      expect(String((r2.content?.[0] as { text: string }).text)).toContain('**已停用**');                  // 文本标注
    } finally {
      await ds.query(`UPDATE projects SET disabled_at = NULL WHERE id = $1`, [projId]);  // 复位，勿污染 afterAll 与后续用例
    }
  });

  it('用例 9：审计——explore 与 history 各留一行 kind=mcp（detail 白名单）；kb_projects 不写审计', async () => {
    const before = await mcpAuditCount(projId);
    const explore = await call('kb_explore', { project: PROJECT_REF, mode: 'symbol', query: 'picStore' });
    expect(explore.isError).toBeFalsy();
    expect(await mcpAuditCount(projId)).toBe(before + 1);

    const history = await call('kb_svn_history', { project: PROJECT_REF, action: 'log', limit: 1 });
    expect(history.isError).toBeFalsy();
    expect(await mcpAuditCount(projId)).toBe(before + 2);

    // 最新 explore 行的 detail 白名单：恰 {tool, user_id, ms}，绝无 token/哈希/明文键
    const rows = await ds.query(
      `SELECT detail FROM sync_events WHERE project_id = $1 AND kind = 'mcp' ORDER BY id DESC LIMIT 2`,
      [projId],
    ) as Array<{ detail: Record<string, unknown> }>;
    const exploreDetail = rows[1].detail;
    expect(Object.keys(exploreDetail).sort()).toEqual(['ms', 'tool', 'user_id']);
    expect(exploreDetail.tool).toBe('kb_explore');
    expect(String(exploreDetail.user_id)).toBe('1');
    expect(Number(exploreDetail.ms)).toBeGreaterThanOrEqual(0);
    expect(rows[0].detail.tool).toBe('kb_svn_history');

    // kb_projects（§13.6）：调用后零新增 mcp 审计行
    const projects = await call('kb_projects', {});
    expect(projects.isError).toBeFalsy();
    expect(await mcpAuditCount(projId)).toBe(before + 2);
  });
});
