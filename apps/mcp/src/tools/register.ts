import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { logError, logInfo, logWarn } from '@kb/shared';
import { kbExplore } from './kb-explore';
import { kbProjects } from './kb-projects';
import { kbSvnHistory } from './kb-svn-history';
import type { ToolContext, ToolDeps, ToolOutput } from './types';

/**
 * 注册三只读工具（T12）：kb_explore / kb_svn_history / kb_projects。
 * - inputSchema 用 zod RawShape（SDK 1.30 registerTool 契约）；描述全中文并标注（只读）；
 * - handler 闭包持有 deps + ctx（每请求新建 server 时注入鉴权身份），统一走 runWithAudit：
 *   计时 → 工具调用 → 审计（kb_explore/kb_svn_history 每调用一行 kind='mcp'，ok/error 都记）；
 * - kb_projects 不写审计（§13.6：不归属单一项目，sync_events.project_id NOT NULL）；
 * - 错误形态：业务错误由工具自身转 isError + 中文文本；未捕获异常在这里兜底转 isError
 *   （日志只记 error message，绝不记请求头/请求体/token），进程与连接不断。
 */

/** ToolOutput → CallToolResult（双形态输出：text 给人、structuredContent 给机器） */
function toResult(out: ToolOutput): {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
} {
  return {
    content: [{ type: 'text', text: out.text }],
    structuredContent: out.structuredContent,
    ...(out.isError ? { isError: true } : {}),
  };
}

/**
 * 统一包装：计时 + 审计 + 兜底。
 * 审计失败不拖垮工具应答（deps.audit 自身兜底，这里再兜一层——审计是旁路，不是事务）。
 * 审计行需要归属项目：projectId 从工具输出的 structuredContent.projectId 读取；
 * 项目都没解析出来（如「项目不存在」）则无从归属，不落审计行。
 */
async function runWithAudit(
  deps: ToolDeps,
  ctx: ToolContext,
  tool: string,
  fn: () => Promise<ToolOutput>,
): Promise<{
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}> {
  const started = Date.now();
  let out: ToolOutput;
  try {
    out = await fn();
  } catch (e) {
    logError('mcp', `${tool} 未捕获异常：${e instanceof Error ? e.message : String(e)}`);
    out = { isError: true, text: '工具内部错误，请稍后重试。', structuredContent: { tool } };
  }
  const projectId = typeof out.structuredContent['projectId'] === 'number' ? (out.structuredContent['projectId'] as number) : null;
  if (projectId !== null) {
    try {
      await deps.audit(projectId, out.isError ? 'error' : 'ok', {
        tool,
        user_id: ctx.userId,
        ms: Date.now() - started,
        ...(out.isError ? { error: out.text } : {}),
      });
    } catch (e) {
      logWarn('mcp', `项目 ${projectId} 审计未写入：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // stdout 镜像：与审计 detail 白名单同字段（tool/user_id/ms），kb_projects（不写审计）也照打
  logInfo('mcp', `工具调用：tool=${tool} user_id=${ctx.userId} ms=${Date.now() - started}${out.isError ? '（isError）' : ''}`);
  return toResult(out);
}

/** 注册三工具（每请求新建的 McpServer 上调用；鉴权身份随 ctx 闭包注入） */
export function registerTools(server: McpServer, deps: ToolDeps, ctx: ToolContext): void {
  const projectField = {
    project: z.union([z.string(), z.number()]).describe('项目引用：「产品/项目」双段 slug（如 surveillance/fgv100）或数字 id'),
  };

  server.registerTool(
    'kb_explore',
    {
      title: '代码检索',
      description: '在指定项目的代码知识库中检索：符号定义（mode=symbol）、全文（mode=full）、调用链（mode=refs， callers+callees）、影响面（mode=impact）。（只读）',
      inputSchema: {
        ...projectField,
        mode: z.enum(['symbol', 'full', 'refs', 'impact']).describe('检索模式'),
        query: z.string().optional().describe('搜索词（mode=symbol/full 时必填）'),
        symbol: z.string().optional().describe('符号名（mode=refs/impact 时必填）'),
        limit: z.number().int().optional().describe('返回条数上限，默认 20，最大 50'),
      },
    },
    (args) => runWithAudit(deps, ctx, 'kb_explore', () => kbExplore(deps, ctx, args)),
  );

  server.registerTool(
    'kb_svn_history',
    {
      title: '提交历史',
      description: '查询指定项目的 svn 提交历史（action=log，读同步缓存并附 asOf 滞后提示）或两个版本间的差异（action=diff，超长自动截断）。（只读）',
      inputSchema: {
        ...projectField,
        action: z.enum(['log', 'diff']).describe('log=提交列表；diff=版本差异'),
        limit: z.number().int().optional().describe('log 返回条数上限，默认 20，最大 100'),
        rev: z.number().int().optional().describe('单提交 diff 的版本号（等价 from=rev-1, to=rev）'),
        from: z.number().int().optional().describe('区间 diff 起始版本（与 to 同用，须小于 to）'),
        to: z.number().int().optional().describe('区间 diff 结束版本'),
        q: z.string().optional().describe('log 按提交说明模糊过滤'),
      },
    },
    (args) => runWithAudit(deps, ctx, 'kb_svn_history', () => kbSvnHistory(deps, ctx, args)),
  );

  server.registerTool('kb_projects', {
    title: '项目清单',
    description: '列出知识库全部项目：项目引用（产品/项目 slug）、索引状态与最近同步版本，用于确定其他工具的 project 参数。（只读）',
  }, () => runWithAudit(deps, ctx, 'kb_projects', () => kbProjects(deps, ctx)));
}
