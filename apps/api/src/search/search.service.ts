import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { join } from 'node:path';
import { buildBrowseUrl } from '@kb/shared';
import type { DataSource } from 'typeorm';
import type { SearchHit, SymbolRef } from '@kb/codegraph-client';
import { CodegraphQueryClient } from '@kb/codegraph-client';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow, workdirOf, type ProjectRow } from '../common/project-row';
import { createProjectSemaphores } from './semaphore';
import { FtsUnavailableError, searchFullText } from './fts';
import type { SearchHitDto } from './dto';

@Injectable()
export class SearchService {
  private readonly semaphores = createProjectSemaphores(3);   // 同项目 CLI 并发 ≤3（design doc 第 7 节）

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly cg: CodegraphQueryClient,
  ) {}

  async search(projectId: number, q: string, mode: 'symbol' | 'full', limit: number): Promise<SearchHitDto[]> {
    if (!q || !q.trim()) throw new BadRequestException('q 必填且非空');
    if (mode !== 'symbol' && mode !== 'full') throw new BadRequestException('mode 只支持 symbol|full');
    const { row, workdir } = await this.readyProject(projectId);
    const hits: Array<SearchHit | { name: string; kind: string; path: string; line: number }> = mode === 'symbol'
      ? await this.semaphores.run(projectId, () => this.cg.query(workdir, q, { limit }))
      : this.fullText(row, workdir, q, limit);
    return hits.map((h) => this.toDto(row, h.name, h.kind, h.path, h.line));
  }

  async refs(projectId: number, symbol: string, kind: 'callers' | 'callees', limit: number): Promise<SearchHitDto[]> {
    if (!symbol?.trim()) throw new BadRequestException('symbol 必填');
    const { row, workdir } = await this.readyProject(projectId);
    const refs: SymbolRef[] = await this.semaphores.run(projectId, () =>
      kind === 'callers' ? this.cg.callers(workdir, symbol, { limit }) : this.cg.callees(workdir, symbol, { limit }));
    return refs.map((r) => this.toDto(row, r.name, r.kind, r.path, r.line));
  }

  /** 统一前置：项目存在 + 索引就绪。三个端点都依赖项目的 .codegraph 索引
   *  （符号/调用链走 CLI，全文面直读 FTS5），未就绪一律 409 而非让 CLI 失败成 500。 */
  private async readyProject(projectId: number): Promise<{ row: ProjectRow; workdir: string }> {
    const row = await getProjectRow(this.ds, projectId);
    if (row.index_status !== 'ready') throw new HttpException('项目索引未就绪', HttpStatus.CONFLICT);
    return { row, workdir: workdirOf(row) };
  }

  /** mode=full：FTS5 直读（设计第 2 节）；索引库缺失/不可读 → 409（就绪性已由 readyProject 前置） */
  private fullText(row: ProjectRow, workdir: string, q: string, limit: number) {
    try {
      return searchFullText(join(workdir, '.codegraph', 'codegraph.db'), q, limit);
    } catch (e) {
      if (e instanceof FtsUnavailableError) throw new HttpException('项目索引不存在', HttpStatus.CONFLICT);
      throw e;
    }
  }

  /** 响应契约唯一出口：{ name, kind, path(项目相对), line, url }；url 由 shared 收口生成 */
  private toDto(row: ProjectRow, name: string, kind: string, path: string, line: number): SearchHitDto {
    return { name, kind, path, line, url: buildBrowseUrl({ productSlug: row.product_slug, projectSlug: row.slug, path, line }) };
  }
}
