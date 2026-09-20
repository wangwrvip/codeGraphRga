import { listProjectMetas } from '@kb/kb-core';
import type { ToolDeps, ToolOutput } from './types';

/**
 * kb_projects：全部项目元信息清单（只读）。
 * **不写审计**（§13.6 已知边界）：sync_events.project_id NOT NULL，本工具不归属任何单一项目，
 * 无从落地审计行——registerTools 对它也不调 audit。
 */
export async function kbProjects(deps: ToolDeps): Promise<ToolOutput> {
  const metas = await listProjectMetas(deps.ds);
  const projects = metas.map((m) => ({
    project: `${m.productSlug}/${m.projectSlug}`,
    name: m.projectName,
    indexStatus: m.indexStatus,
    lastSyncedRev: m.lastSyncedRev,
  }));
  const text = [
    `共 ${projects.length} 个项目：`,
    ...projects.map((p) => `- ${p.project}（${p.name}，索引 ${p.indexStatus}，最近同步 ${p.lastSyncedRev === null ? '无记录' : `r${p.lastSyncedRev}`}）`),
  ].join('\n');
  return { text, structuredContent: { total: projects.length, projects } };
}
