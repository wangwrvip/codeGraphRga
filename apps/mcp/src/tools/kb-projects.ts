import { listProjectMetas } from '@kb/kb-core';
import { toViewer, type ToolContext, type ToolDeps, type ToolOutput } from './types';

/**
 * kb_projects：项目元信息清单（只读）。
 * group-project-access：user 只回其可访问项目（total 同步收窄，design §2.4）。
 * **不写审计**（§13.6 已知边界）：sync_events.project_id NOT NULL，本工具不归属任何单一项目，
 * 无从落地审计行——registerTools 对它也不调 audit。
 */
export async function kbProjects(deps: ToolDeps, ctx: ToolContext): Promise<ToolOutput> {
  const metas = await listProjectMetas(deps.ds, toViewer(ctx));
  const projects = metas.map((m) => ({
    project: `${m.productSlug}/${m.projectSlug}`,
    name: m.projectName,
    indexStatus: m.indexStatus,
    lastSyncedRev: m.lastSyncedRev,
    disabledAt: m.disabledAt,
  }));
  const text = [
    `共 ${projects.length} 个项目：`,
    ...projects.map((p) => `- ${p.project}（${p.name}，索引 ${p.indexStatus}，最近同步 ${p.lastSyncedRev === null ? '无记录' : `r${p.lastSyncedRev}`}${p.disabledAt ? '，**已停用**' : ''}）`),
  ].join('\n');
  return { text, structuredContent: { total: projects.length, projects } };
}
