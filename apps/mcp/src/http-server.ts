import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { PatIdentity } from '@kb/kb-core';
import type { DataSource } from 'typeorm';
import { authenticate } from './auth';
import type { TokenBucket } from './rate-limit';

/**
 * MCP 的 HTTP 服务本体（T11）：node:http 的 RequestListener，非 Nest——
 * MCP 是独立进程（计划 3.1），不复用 api 的会话体系，鉴权走 PAT。
 *
 * 路由契约：
 * - GET /healthz：免鉴权 200 {"ok":true}（compose healthcheck 用）；
 * - POST /mcp：authenticate → null 则 401 {"error":"invalid_token"}；limiter.take(userId) 为 false 则 429；
 *   否则每请求新建 StreamableHTTPServerTransport（sessionIdGenerator: undefined，stateless §6.1）
 *   并 server.connect + handleRequest，用后即关——进程内不保留任何会话状态；
 * - GET/DELETE /mcp：405（stateless 单传输不支持会话初始化与通知）；
 * - 其余路径：404。
 * 零写副作用：本文件对 ds 只有 verifyPat 的只读查询（last_used_at 节流写为 T5 既有语义）。
 */

/** 鉴权身份 → 已注册三工具的 McpServer（T12 提供 registerTools；骨架阶段允许空注册） */
export interface McpHttpDeps {
  ds: DataSource;
  makeServer: (identity: PatIdentity) => McpServer;
  limiter: TokenBucket;
}

/** 统一的 JSON 响应出口 */
function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(body));
}

/** 读完请求体并 JSON.parse；空体按 {}；非法 JSON 抛错由调用方转 400 */
function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw.trim() === '' ? {} : JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

async function handle(deps: McpHttpDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');

  // healthz 免鉴权：只回答进程活着，不暴露任何信息
  if (url.pathname === '/healthz') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (url.pathname === '/mcp') {
    // stateless：不支持 GET（服务端通知流）与 DELETE（会话终止），直接 405
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: '方法不允许，仅支持 POST' }, { Allow: 'POST' });
      return;
    }
    const identity = await authenticate(deps.ds, req.headers.authorization);
    if (!identity) {
      sendJson(res, 401, { error: 'invalid_token' });
      return;
    }
    if (!deps.limiter.take(identity.userId)) {
      sendJson(res, 429, { error: '请求过于频繁，请稍后重试' });
      return;
    }
    // stateless（§6.1）：每请求新建 transport 与 server，不共享会话；响应用完即关
    const server = deps.makeServer(identity);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });
    await server.connect(transport);
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch {
      if (!res.destroyed) sendJson(res, 400, { error: '请求体不是合法 JSON' });
      return;
    }
    // 解析好的 body 交给 transport（等价于官方 stateless 模式的 body-parser 接线）
    await transport.handleRequest(req, res, body);
    return;
  }

  sendJson(res, 404, { error: '路径不存在' });
}

/** 组装 RequestListener：顶层兜底保证未预期异常不杀死进程（鉴权/限流的异常已各自收敛）。
 *  结构化日志只记 error message（T11 审查 M-2 顺带修）——绝不记请求头/请求体/token，
 *  与「PAT 明文零落日志」红线对齐。 */
export function createMcpApp(deps: McpHttpDeps): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    handle(deps, req, res).catch((error: unknown) => {
      console.error(JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        scope: 'mcp-http',
        msg: error instanceof Error ? error.message : String(error),
      }));
      if (!res.headersSent) sendJson(res, 500, { error: '服务内部错误' });
      else res.end();
    });
  };
}
