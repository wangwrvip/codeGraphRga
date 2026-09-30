import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { createDataSource } from '@kb/db';
import { spawnCliRunner, writeAudit, type PatIdentity } from '@kb/kb-core';
import { SvnClient } from '@kb/svn-client';
import { MCP_RATE_BURST, loadPlatformConfig, logError, logInfo, logWarn } from '@kb/shared';
import { createMcpApp } from './http-server';
import { TokenBucket } from './rate-limit';
import { registerTools } from './tools/register';
import type { ToolDeps } from './tools/types';

/**
 * MCP 独立进程入口（T11 骨架 + T12 工具接线）：loadPlatformConfig → createDataSource（worker 同款）→
 * 令牌桶（进程内，重启清零为已知边界 §6.2）→ HTTP 监听 cfg.mcp.port。
 * makeServer 每请求新建 McpServer 并 registerTools 注入鉴权身份（stateless §6.1；
 * deps/cg/svn/信号量池为进程级单例——MCP 进程是检索信号量的第三池，设计 §3）。
 * 零写副作用：对 ds 只有 verifyPat 的只读查询与 kind='mcp' 审计写入（设计钦定的唯一写面）。
 */
async function main(): Promise<void> {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg);
  await ds.initialize();
  const limiter = new TokenBucket(cfg.mcp.rateLimitPerMin, MCP_RATE_BURST);
  const deps: ToolDeps = {
    ds,
    cg: new CodegraphQueryClient(),
    svn: new SvnClient(),
    cfg,
    run: spawnCliRunner(),
    // 审计失败不拖垮工具应答：只告警不上抛（detail 白名单由 registerTools 收口）
    audit: async (projectId, status, detail) => {
      try {
        await writeAudit(ds, projectId, 'mcp', status, detail);
      } catch (e) {
        logWarn('mcp', `项目 ${projectId} 审计未写入：${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
  const makeServer = (identity: PatIdentity): McpServer => {
    const server = new McpServer({ name: 'kb', version: '0.1.0' });
    registerTools(server, deps, { userId: identity.userId, role: identity.role });
    return server;
  };
  createServer(createMcpApp({ ds, makeServer, limiter })).listen(cfg.mcp.port, () => {
    logInfo('mcp', `已监听端口 ${cfg.mcp.port}（限流 ${cfg.mcp.rateLimitPerMin}/分钟，burst ${MCP_RATE_BURST}）`);
  });
}

main().catch((error: unknown) => {
  logError('mcp', `启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
