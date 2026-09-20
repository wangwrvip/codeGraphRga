import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { DataSource } from 'typeorm';
import { createMcpApp, type McpHttpDeps } from './http-server';
import { TokenBucket } from './rate-limit';

/**
 * http-server.ts 用例（T11）：node:http 起随机端口 + 原生 fetch 全链路打真 HTTP；
 * makeServer 返回最小 McpServer（无工具注册，骨架允许）；鉴权用 fake ds 注入 verifyPat 替身。
 * 断言聚焦路由与状态码契约：401 体恰为 {"error":"invalid_token"}、429 按 userId、405/404、healthz 免鉴权。
 */

const servers: Array<{ close: () => Promise<unknown> }> = [];

/** fake ds：mode 决定 verifyPat 的 SELECT 行为——'none' 查无 / 'throw' 底层抛错 / 'valid' 命中未吊销行 */
function makeDs(mode: 'none' | 'throw' | 'valid'): DataSource {
  const validRow = [{ id: 7, user_id: 3, username: 'tester', role: 'user', revoked_at: null, last_used_at: null }];
  const query = async (): Promise<unknown[]> => {
    if (mode === 'throw') throw new Error('注入的底层失败');
    return mode === 'valid' ? validRow : [];
  };
  return { query } as unknown as DataSource;
}

/** 起一个随机端口的应用实例（每用例独立 limiter/ds，互不串扰） */
async function startApp(opts: { limiter: TokenBucket; ds: DataSource }): Promise<string> {
  const deps: McpHttpDeps = {
    ds: opts.ds,
    // 骨架阶段允许空注册的工厂（T12 换成注册三工具的实现）
    makeServer: (): McpServer => new McpServer({ name: 'kb-mcp-test', version: '0.0.0' }),
    limiter: opts.limiter,
  };
  const server = createServer(createMcpApp(deps));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

/** POST /mcp 的统一发法：JSON + 双 Accept（SDK 要求同时接受 json 与 event-stream） */
function postMcp(url: string, opts: { token?: string; body?: unknown } = {}): Promise<Response> {
  return fetch(`${url}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    body: JSON.stringify(opts.body ?? {}),
  });
}

/** 合法 initialize 请求（stateless 下每请求新建 transport，无需后续序列） */
const initializeBody = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'vitest', version: '0' } },
};

afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

describe('createMcpApp：路由 / 鉴权 / 限流（HTTP 全链路）', () => {
  it('POST /mcp 无 Authorization → 401 且响应体恰为 {"error":"invalid_token"}', async () => {
    const url = await startApp({ limiter: new TokenBucket(30, 10), ds: makeDs('none') });
    const res = await postMcp(url);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('{"error":"invalid_token"}');
  });

  it('POST /mcp 带 token 但 verifyPat 失败（底层抛错）→ 同一 401（不区分原因）', async () => {
    const url = await startApp({ limiter: new TokenBucket(30, 10), ds: makeDs('throw') });
    const res = await postMcp(url, { token: 'kbp_x' });
    expect(res.status).toBe(401);
    expect(await res.text()).toBe('{"error":"invalid_token"}');
  });

  it('GET /healthz → 200 {"ok":true}（免鉴权，compose healthcheck 用）', async () => {
    const url = await startApp({ limiter: new TokenBucket(30, 10), ds: makeDs('none') });
    const res = await fetch(`${url}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"ok":true}');
  });

  it('限流：limiter burst=1 → 第 1 个合法请求 200（成功路径防 500 回归），第 2 个合法请求 429（按 userId 计数）', async () => {
    const url = await startApp({ limiter: new TokenBucket(60, 1), ds: makeDs('valid') });
    const first = await postMcp(url, { token: 'kbp_ok', body: initializeBody });
    expect(first.status).toBe(200);   // T11 审查 M-1 顺带收紧：成功路径钉死 200（minimal McpServer 可完整应答 initialize）
    const second = await postMcp(url, { token: 'kbp_ok', body: initializeBody });
    expect(second.status).toBe(429);
  });

  it('GET /mcp 与 DELETE /mcp → 405（stateless 单传输不支持会话初始化与通知）', async () => {
    const url = await startApp({ limiter: new TokenBucket(30, 10), ds: makeDs('none') });
    const get = await fetch(`${url}/mcp`);
    expect(get.status).toBe(405);
    const del = await fetch(`${url}/mcp`, { method: 'DELETE' });
    expect(del.status).toBe(405);
  });
});
