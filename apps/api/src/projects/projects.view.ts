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
    // mTLS 客户端证书是独立于 CA 信任链的第二件套，web 表单/列表要区分展示
    hasClientCert: p.hasClientCert,
    status: p.status,
    indexStatus: p.indexStatus,
    lastSyncedRev: p.lastSyncedRev ?? null,
    errorMsg: p.errorMsg ?? null,
    workdir: projectWorkdir(productsRoot, productSlug, p.slug), // 规范路径 products/<产品>/<项目>/
    // —— 项目级配置（T22）：按值回显；hook token 只出掩码 ——
    // 掩码在写入口（service）算好存进 `hook_token_masked`，这里不回读密文、不解密、不派生明文。
    watchIntervalSec: p.watchIntervalSec ?? null,
    quietHours: p.quietHours ?? null,
    autoReview: p.autoReview,
    defaultReviewerIds: p.defaultReviewerIds ?? null,
    reviewTimeoutHours: p.reviewTimeoutHours ?? null,
    reviewEscalateHours: p.reviewEscalateHours ?? null,
    aiReviewEnabled: p.aiReviewEnabled,
    aiEngine: p.aiEngine,
    llmSummaryEnabled: p.llmSummaryEnabled,
    hookTokenMasked: p.hookTokenMasked ?? null,
    // project-disable：唯一「停用与否」的读侧事实源；凭据仍不出 API（本函数即收口）
    disabledAt: p.disabledAt ? new Date(p.disabledAt).toISOString() : null,
    models: p.models ?? [],   // customization-entry：登记的设备型号（空数组=未登记）
  };
}
