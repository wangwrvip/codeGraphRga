import type { DataSource, EntityManager } from 'typeorm';

/**
 * sync_events.kind 的合法取值（写侧收口）。'user-admin'：管理员账号生命周期事件
 * （admin-user-management）——平台级、无项目归属（projectId 传 null）。
 */
export type AuditKind =
  // 'impact'：影响面编排自己的事件（如下游 notify/review 的投递重放/去重）。
  // 为什么不用 'watch'/'notify'/'review'：那条审计描述的既不是代码同步也不是某一条链路的产物，
  // 而是「impact 对下游做了什么决策」；用别的 kind 会让时间线归因错位。
  // 'qa'/'mcp'：问答与 MCP 访问的事件（ai-qa-and-mcp 追加）。
  | 'svn' | 'index' | 'watch' | 'notify' | 'review' | 'ai' | 'impact' | 'qa' | 'mcp'
  // 'cred'：凭据面事件。两类写入方：api 上传 p12 转换（projects.service 的 create/update，
  // detail 白名单 {op:'p12-convert'}）与 worker 解密凭据（svn-sync.processor / impact.processor /
  // ai-review-worker.service / review-files.store 四处，detail 白名单
  // {op:'decrypt', usernameMasked, hasCert, hasClientCert}）——两形皆无凭据材料。
  | 'cred'
  // 'project-access'：项目可访问用户名单变更（group-project-access；project-admin-delegation 补 actor）。
  // detail 白名单 {action, actor:{id,username,role}, added:[{id,username}], removed:[{id,username}]}——无密码/邮箱/凭据材料。
  | 'project-access'
  // 'user-admin'：账号管理写操作（create/reset-password/set-email/disable/enable）。
  // detail 白名单 {action, targetUserId, username[, role]}，绝不含密码材料。
  | 'user-admin'
  // 'review-routes'：评审人路由整体替换（multi-reviewer-consensus）。detail 白名单
  // {action:'replace', actor:{id,username,role}, added:[{pattern,reviewerIds,priority}], removed:[...]}——无敏感材料。
  | 'review-routes'
  // 'project-admin'：项目生命周期写操作（disable/restore）。detail 白名单
  // {action:'disable'|'restore', actor:{id,username,role}[, reason]}——绝不含凭据材料。
  // 与平台级 'user-admin'（projectId=null）对称：本 kind 带项目归属，时间线按项目聚合。
  // ⚠ sync_events.kind 是 VARCHAR(16) 且无 CHECK：新成员免迁移，但长度必须 ≤16（本值 13），勿加长。
  | 'project-admin'
  // 'customization'：定制台账写操作（create/update/delete/import/revision-add/revision-remove，
  //   customization-docs 追加 doc-upload/doc-delete）。detail 白名单
  //   {action, actor:{id,username,role}, customId[, models, customDate, changed, revisions, total,
  //   insertedCount, skippedCount, failedCount, failed:[{line,reason}], via:'entry',
  //   filename, bytes, sha256(前8位)]}——无敏感材料、无文件内容。
  // ⚠ sync_events.kind 是 VARCHAR(16) 且无 CHECK：本值 13 字符，勿加长。
  | 'customization';

/** sync_events：全程审计单一事实源。detail 一律不落明文密码/完整证书。 */
export async function writeAudit(
  // DataSource | EntityManager：事务内的调用方传 mgr（业务写与审计同事务原子），传 DataSource 照旧
  ds: DataSource | EntityManager,
  // null = 平台级事件（无项目归属；依赖 sync_events.project_id 可空迁移 1760000000008）
  projectId: number | null,
  kind: AuditKind,
  status: 'ok' | 'error' | 'info',
  detail: Record<string, unknown>,
): Promise<void> {
  await ds.query(
    'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
    [projectId, kind, status, JSON.stringify(detail)],
  );
}
