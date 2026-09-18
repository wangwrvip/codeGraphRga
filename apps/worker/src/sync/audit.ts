import type { DataSource } from 'typeorm';

/** sync_events：全程审计单一事实源。detail 一律不落明文密码/完整证书。 */
export async function writeAudit(
  ds: DataSource,
  projectId: number,
  kind: 'svn' | 'index' | 'cred' | 'watch' | 'notify' | 'review' | 'ai',
  status: 'ok' | 'error' | 'info',
  detail: Record<string, unknown>,
): Promise<void> {
  await ds.query(
    'INSERT INTO sync_events (project_id, kind, status, detail) VALUES ($1,$2,$3,$4)',
    [projectId, kind, status, JSON.stringify(detail)],
  );
}
