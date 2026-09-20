import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createDataSource } from '@kb/db';
import { MCP_RATE_BURST, loadPlatformConfig } from '@kb/shared';
import { createMcpApp } from './http-server';
import { TokenBucket } from './rate-limit';

/**
 * MCP 独立进程入口（T11 骨架）：loadPlatformConfig → createDataSource（worker 同款）→
 * 令牌桶（进程内，重启清零为已知边界 §6.2）→ HTTP 监听 cfg.mcp.port。
 * 本任务不接任何工具：makeServer 先空注册保证骨架可起，T12 换成注册三工具的实现。
 * 零业务写：DataSource 只供 verifyPat 的只读查询（last_used_at 节流写为 T5 既有语义）。
 */
async function main(): Promise<void> {
  const cfg = loadPlatformConfig(process.cwd());
  const ds = createDataSource(cfg.pg);
  await ds.initialize();
  const limiter = new TokenBucket(cfg.mcp.rateLimitPerMin, MCP_RATE_BURST);
  // TODO(T12)：接入 registerTools（kb_explore / kb_svn_history / kb_projects）
  const makeServer = (): McpServer => new McpServer({ name: 'kb-mcp', version: '0.1.0' });
  createServer(createMcpApp({ ds, makeServer, limiter })).listen(cfg.mcp.port, () => {
    console.log(`[mcp] 已监听端口 ${cfg.mcp.port}（限流 ${cfg.mcp.rateLimitPerMin}/分钟，burst ${MCP_RATE_BURST}）`);
  });
}

main().catch((error: unknown) => {
  console.error('[mcp] 启动失败：', error);
  process.exit(1);
});
