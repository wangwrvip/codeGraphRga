import { projectWorkdir, type ProjectViewDto } from '@kb/shared';
import type { ProjectEntity } from '@kb/db';

/** 实体 → 视图 DTO。此函数是"凭据不出 API"的收口：任何新字段必须显式挑选。 */
export function toProjectView(p: ProjectEntity, productSlug: string, productsRoot: string): ProjectViewDto {
  return {
    id: p.id,
    productSlug,
    slug: p.slug,
    name: p.name,
    svnUrl: p.svnUrl,
    hasCredentials: !!p.credEnc,
    usernameMasked: p.credUsernameMasked ?? null,
    hasCert: p.hasCert,
    status: p.status,
    indexStatus: p.indexStatus,
    lastSyncedRev: p.lastSyncedRev ?? null,
    errorMsg: p.errorMsg ?? null,
    workdir: projectWorkdir(productsRoot, productSlug, p.slug), // 规范路径 products/<产品>/<项目>/
  };
}
