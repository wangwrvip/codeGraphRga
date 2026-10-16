import type { DataSource } from 'typeorm';
import { loadPlatformConfig, projectWorkdir } from '@kb/shared';

/** search/browse/history 共用的项目行读取（只读；p.* 含凭据密文列，仅供 worker 同款解密流程使用，
 *  绝不整行返回给前端——响应一律走白名单字段）。ProjectsService 不外曝，避免改 change 1/2 资产。 */
export interface ProjectRow {
  id: number; slug: string; name: string; svn_url: string; product_slug: string;
  status: string; index_status: string;
  cred_enc: string | null; cred_iv: string | null; cred_tag: string | null;
  has_cert: boolean; cert_enc: string | null; cert_iv: string | null; cert_tag: string | null;
  /** project-disable：停用时刻（可空）。声明为可选 —— SELECT p.* 已含该列，
   *  读侧（history 滞后回源 / QA notice）据此停掉自动行为；可选性保证既有夹具零改动。 */
  disabled_at?: Date | null;
}

/** 中性 Error（§3）：本包无 Nest 依赖；api 边界（project-row 薄壳）负责把本错误映射为 404。 */
export class ProjectNotFoundError extends Error {}

/** 原为 api 侧 getProjectRow（抛 HttpException）；迁入 kb-core 后改抛中性 ProjectNotFoundError，
 *  SQL 与 ProjectRow 形状逐字不变。 */
export async function getProjectRowCore(ds: DataSource, id: number): Promise<ProjectRow> {
  const rows = await ds.query(
    `SELECT p.*, pr.slug AS product_slug FROM projects p JOIN products pr ON pr.id = p.product_id WHERE p.id = $1`, [id],
  );
  if (!rows[0]) throw new ProjectNotFoundError('项目不存在');
  return rows[0] as ProjectRow;
}

export function workdirOf(row: ProjectRow): string {
  return projectWorkdir(loadPlatformConfig(process.cwd()).productsRoot, row.product_slug, row.slug);
}
