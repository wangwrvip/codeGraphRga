/**
 * @kb/kb-core：api / worker / mcp 三端共享层（ai-qa-and-mcp）。
 * 本包无 Nest 依赖：错误类型是中性 Error，HTTP 语义映射（如 404）由 api 侧薄壳完成。
 * T2 迁入 project / auth-decrypt / source / budget / audit；T3 迁入 retrieval / history-core。
 */
export { getProjectRowCore, workdirOf, ProjectNotFoundError } from './project';
export type { ProjectRow } from './project';
export { CredentialUnavailableError, decryptProjectAuth, parseCredBlob } from './auth-decrypt';
export { codegraphNodeArgs, parseCodegraphNodeOutput, UnparsableCodegraphOutputError, codegraphNode, spawnCliRunner } from './source';
export type { CliRunner } from './source';
export { TRUNCATION_MARK, pickContext, flattenDiff, formatImpact, diffFileCost, splitIntoBatches } from './budget';
export { writeAudit, type AuditKind } from './audit';
export { Semaphore, createProjectSemaphores } from './semaphore';
export { FtsUnavailableError, sanitizeFtsQuery, searchFullText } from './fts';
export type { FtsRow } from './fts';
export { IndexNotReadyError, toHitDto, assertIndexReady, Retrieval } from './retrieval';
export type { HitDtoLike } from './retrieval';
export { SvnUnreachableError, queryCommitsPage, queryMaxRevision, queryAsOf, svnDiffParsed } from './history-core';
export type { CommitFilterCore, CommitRowCore } from './history-core';
export { generatePat, hashPat, verifyPat, createPatRow, listPatRows, revokePatRow } from './pat';
export type { PatGenerated, PatIdentity, PatRowView } from './pat';
export { generateShareToken, hashShareToken, verifyShareToken, rotateShareToken } from './review-share-token';
export type { ShareTokenGenerated } from './review-share-token';
export { listProjectMetas, resolveProject } from './projects-meta';
export type { ProjectMeta } from './projects-meta';
export { canAccess, visibleProjectIds } from './project-access';
export type { Viewer } from './project-access';
