import type { DataSource } from 'typeorm';
import type { ProjectRow } from './project';
import type { Viewer } from './project-access';

/**
 * kb_projects 项目元信息工具（T5）：kb_projects 工具（T12）与 kb_explore 的 project 解析共用。
 * 只读 SQL，无 Nest 依赖；「项目不存在」返回 null，由调用方（MCP 工具）给出
 * 「项目不存在 + 可用清单」提示，本包不做 HTTP 语义映射。
 */

export interface ProjectMeta {
  productId: number;
  productSlug: string;
  projectId: number;
  projectSlug: string;
  projectName: string;
  indexStatus: string;
  lastSyncedRev: number | null;
  /** project-disable：停用时刻（ISO 或 null）；MCP 项目清单据此标注「已停用」 */
  disabledAt: string | null;
}

/**
 * 全部项目的元信息清单（按产品/项目 slug 排序），用作可用项目提示与 kb_projects 返回体。
 * group-project-access：可选 viewer——user 时 JOIN 白名单只回其可访问项目；
 * 不传或 admin 时既有全量 SQL（既有调用方零破坏）。
 */
export async function listProjectMetas(ds: DataSource, viewer?: Viewer): Promise<ProjectMeta[]> {
  const rows = viewer && viewer.role !== 'admin'
    ? await ds.query(
      `SELECT pr.id AS product_id, pr.slug AS product_slug, p.id AS project_id, p.slug AS project_slug,
              p.name AS project_name, p.index_status, p.last_synced_rev, p.disabled_at
       FROM projects p JOIN products pr ON pr.id = p.product_id
       JOIN project_user_access pua ON pua.project_id = p.id AND pua.user_id = $1
       ORDER BY pr.slug, p.slug`,
      [viewer.id],
    )
    : await ds.query(
      `SELECT pr.id AS product_id, pr.slug AS product_slug, p.id AS project_id, p.slug AS project_slug,
              p.name AS project_name, p.index_status, p.last_synced_rev, p.disabled_at
       FROM projects p JOIN products pr ON pr.id = p.product_id
       ORDER BY pr.slug, p.slug`,
    );
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    productId: Number(r.product_id),
    productSlug: String(r.product_slug),
    projectId: Number(r.project_id),
    projectSlug: String(r.project_slug),
    projectName: String(r.project_name),
    indexStatus: String(r.index_status),
    lastSyncedRev: r.last_synced_rev === null ? null : Number(r.last_synced_rev),
    disabledAt: r.disabled_at == null ? null : new Date(r.disabled_at as string).toISOString(),
  }));
}

/**
 * 解析项目引用：'产品/项目'（双 slug）或数字 id（含数字字符串）→ 完整项目行；
 * 未命中（形态不符 / id 不存在 / slug 对不上）一律 null。
 * 返回形状与 getProjectRowCore 相同（ProjectRow，含凭据密文列，仅供服务端解密流程使用）。
 */
export async function resolveProject(ds: DataSource, ref: string | number): Promise<ProjectRow | null> {
  const numeric = typeof ref === 'number' ? ref : /^\d+$/.test(ref) ? Number(ref) : null;
  let rows: unknown[];
  if (numeric !== null) {
    rows = await ds.query(
      `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id WHERE p.id = $1`,
      [numeric],
    );
  } else if (typeof ref === 'string') {
    const parts = ref.split('/');
    // 只接受「产品/项目」双段形态；单段/多段视为未命中，不给模糊匹配
    rows = parts.length === 2
      ? await ds.query(
        `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id WHERE pr.slug = $1 AND p.slug = $2`,
        [parts[0], parts[1]],
      )
      : [];
  } else {
    rows = [];
  }
  return (rows[0] as ProjectRow | undefined) ?? null;
}
