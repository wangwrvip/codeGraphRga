import type { DataSource } from 'typeorm';

/** sync_events：全程审计单一事实源。detail 一律不落明文密码/完整证书。 */
export async function writeAudit(
  ds: DataSource,
  projectId: number,
  // 'impact'：影响面编排自己的事件（如下游 notify/review 的投递重放/去重）。
  // 为什么不用 'watch'/'notify'/'review'：那条审计描述的既不是代码同步也不是某一条链路的产物，
  // 而是「impact 对下游做了什么决策」；用别的 kind 会让时间线归因错位。
  // 'qa'/'mcp'：问答与 MCP 访问的事件（ai-qa-and-mcp 追加；本迁入唯一的类型面扩展）。
  kind: 'svn' | 'index' | 'cred' | 'watch' | 'notify' | 'review' | 'ai' | 'impact' | 'qa' | 'mcp',
  status: 'ok' | 'error' | 'info',
  detail: Record<string, unknown>,
): Promise<void> {
  await ds.query(
    'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
    [projectId, kind, status, JSON.stringify(detail)],
  );
}
