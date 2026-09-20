import { buildBrowseUrl } from '@kb/shared';
import type { CodegraphQueryClient, ImpactRef, SearchHit, SymbolRef } from '@kb/codegraph-client';
import type { ProjectRow } from './project';
import { createProjectSemaphores } from './semaphore';
import { searchFullText, type FtsRow } from './fts';

/** 项目索引未就绪（中性 Error，本包无 Nest 依赖）：api 侧映射 409（见 search.service 的 readyProject）。 */
export class IndexNotReadyError extends Error {}

/** hit→DTO 形状：api 的 SearchHitDto 与后续 QaDegradedHit 共用此形状。 */
export interface HitDtoLike { name: string; kind: string; path: string; line: number; url: string }

/** hit→DTO（buildBrowseUrl）映射的唯一出口（§3）：定位链接统一由 shared 收口生成。 */
export function toHitDto(
  ctx: { productSlug: string; projectSlug: string },
  name: string,
  kind: string,
  path: string,
  line: number,
): HitDtoLike {
  return {
    name, kind, path, line,
    url: buildBrowseUrl({ productSlug: ctx.productSlug, projectSlug: ctx.projectSlug, path, line }),
  };
}

/** 统一就绪判定：非 'ready' 一律抛 IndexNotReadyError，由 api 边界映射 409，
 *  而非让 CLI 失败冒成 500（原 api SearchService.readyProject 的内联判定）。 */
export function assertIndexReady(row: Pick<ProjectRow, 'index_status'>): void {
  if (row.index_status !== 'ready') throw new IndexNotReadyError('项目索引未就绪');
}

/** 检索核（原 api SearchService 内联逻辑）：信号量（每项目 ≤maxPerProject、项目间不互斥）
 *  包裹 CLI 查询；FTS 直读不走信号量（无子进程）。无 Nest 依赖，api / 后续 QA / MCP 三端共用。 */
export class Retrieval {
  private readonly semaphores: ReturnType<typeof createProjectSemaphores>;

  constructor(
    private readonly cg: Pick<CodegraphQueryClient, 'query' | 'callers' | 'callees' | 'impact'>,
    maxPerProject = 3,
  ) {
    this.semaphores = createProjectSemaphores(maxPerProject);
  }

  /** 符号检索：codegraph query（搜索词经 -- 位置参数传递，以 - 开头不被当 flag） */
  symbolSearch(projectId: number, workdir: string, q: string, limit: number): Promise<SearchHit[]> {
    return this.semaphores.run(projectId, () => this.cg.query(workdir, q, { limit }));
  }

  /** mode=full：FTS5 只读直读 <workdir>/.codegraph/codegraph.db；FtsUnavailableError 原样上抛（api 映射 409） */
  fullTextSearch(projectId: number, dbPath: string, q: string, limit: number): FtsRow[] {
    return searchFullText(dbPath, q, limit);
  }

  /** 调用方检索（refs 的一半，与 callees 共享同一信号量池） */
  callers(projectId: number, workdir: string, symbol: string, limit: number): Promise<SymbolRef[]> {
    return this.semaphores.run(projectId, () => this.cg.callers(workdir, symbol, { limit }));
  }

  /** 被调用方检索（refs 的另一半；设计 §3「refs」整体入本类，SearchService 两分支都走这里） */
  callees(projectId: number, workdir: string, symbol: string, limit: number): Promise<SymbolRef[]> {
    return this.semaphores.run(projectId, () => this.cg.callees(workdir, symbol, { limit }));
  }

  /** 影响半径：depth 缺省 2（与 CodegraphQueryClient.impact 的默认对齐，此处显式化） */
  impact(projectId: number, workdir: string, symbol: string, depth?: number): Promise<ImpactRef[]> {
    return this.semaphores.run(projectId, () => this.cg.impact(workdir, symbol, { depth: depth ?? 2 }));
  }
}
