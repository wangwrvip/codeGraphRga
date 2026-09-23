import type { DataSource } from 'typeorm';
import type { CodegraphQueryClient } from '@kb/codegraph-client';
import type { SvnClient } from '@kb/svn-client';
import { listProjectMetas, type CliRunner, type Viewer } from '@kb/kb-core';
import type { PlatformConfig } from '@kb/shared';

/**
 * MCP 三工具的共享类型与小工具（T12）。
 * 依赖全部走注入（ds/cg/svn/cfg/run/audit）：生产由 main.ts 组装，测试用 fake 逐项替换。
 */

/** 鉴权身份（每请求新建 server 时由 registerTools 闭包注入）；userId/role 只来自 PAT 鉴权，绝不取请求体 */
export interface ToolContext {
  userId: number;
  /** 'admin' | 'user'（verifyPat 的 users.role 原样透传）；非 'admin' 一律按 user 收敛 */
  role: string;
}

/** ToolContext → kb-core Viewer（group-project-access：MCP 与 REST 同源判定） */
export function toViewer(ctx: ToolContext): Viewer {
  return { id: ctx.userId, role: ctx.role === 'admin' ? 'admin' : 'user' };
}

export interface ToolDeps {
  ds: DataSource;
  cg: CodegraphQueryClient;
  svn: SvnClient;
  cfg: PlatformConfig;
  run: CliRunner;
  /** 审计闭包：写 sync_events kind='mcp'（detail 白名单 {tool, user_id, ms, error?}，绝不含 token/哈希/明文） */
  audit: (projectId: number, status: 'ok' | 'error', detail: Record<string, unknown>) => Promise<void>;
}

/** 工具统一输出形态：text 给人读，structuredContent 给机器读；isError=true 时 text 是中文错误说明 */
export interface ToolOutput {
  text: string;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}

/** absoluteUrl = KB_WEB_BASE_URL + 相对 url（未配置则原样——与通知链接同口径） */
export function absoluteUrl(cfg: PlatformConfig, url: string): string {
  return cfg.webBaseUrl ? `${cfg.webBaseUrl}${url}` : url;
}

/** 数值入参钳位：缺省/非法回默认值，截断取整后夹进 [1, max]（与 api clampInt 同口径） */
export function clampLimit(raw: number | undefined, def: number, max: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return def;
  return Math.max(1, Math.min(max, Math.trunc(raw)));
}

/** 构造「项目不存在」输出：附可用项目清单（产品/项目 slug），帮助调用方自查引用写法。
 * group-project-access：viewer 为 user 时可用清单只含其可访问项目（否则拒绝信息本身泄露全量项目清单）。 */
export async function projectNotFoundOutput(deps: ToolDeps, ref: string | number, viewer?: Viewer): Promise<ToolOutput> {
  const metas = await listProjectMetas(deps.ds, viewer);
  const available = metas.map((m) => `${m.productSlug}/${m.projectSlug}`);
  return {
    isError: true,
    text: `项目不存在（引用：${String(ref)}）。可用项目：${available.length > 0 ? available.join('、') : '（暂无）'}。项目引用须为「产品/项目」双段 slug 或数字 id。`,
    structuredContent: { ref: String(ref), availableProjects: available },
  };
}
