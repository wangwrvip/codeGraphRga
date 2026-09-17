import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig } from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow } from '../common/project-row';
import { SyncQueueService } from '../queue/sync-queue.service';
import { decryptProjectAuth } from './project-auth';
import { LruTtlCache } from './lru-ttl-cache';
import type { CommitFilter, CommitItem, CommitsPage } from './types';

const HEAD_CACHE_LIMIT = 100;
const HEAD_CACHE_TTL_MS = 60_000;   // design doc 第 4 节：svn info 60s 内存缓存

@Injectable()
export class HistoryService {
  private readonly svn = new SvnClient();
  private readonly headCache = new LruTtlCache<number>(HEAD_CACHE_LIMIT, HEAD_CACHE_TTL_MS);

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly queue: SyncQueueService,
  ) {}

  /** 列表：commits 缓存表为事实源（全参数化 WHERE）；滞后判定 best-effort，svn 失败一律吞掉 */
  async commits(projectId: number, f: CommitFilter): Promise<CommitsPage> {
    const row = await getProjectRow(this.ds, projectId);
    if (f.from && !/^\d{4}-\d{2}-\d{2}$/.test(f.from)) throw new BadRequestException('from 必须是 YYYY-MM-DD');
    if (f.to && !/^\d{4}-\d{2}-\d{2}$/.test(f.to)) throw new BadRequestException('to 必须是 YYYY-MM-DD');

    const where = ['project_id = $1'];
    const params: unknown[] = [projectId];
    if (f.author) { params.push(f.author); where.push(`author = $${params.length}`); }
    if (f.from) { params.push(`${f.from} 00:00:00`); where.push(`commit_date >= $${params.length}::timestamptz`); }
    if (f.to) { params.push(`${f.to} 23:59:59`); where.push(`commit_date <= $${params.length}::timestamptz`); }
    if (f.q) { params.push(`%${f.q}%`); where.push(`message ILIKE $${params.length}`); }
    const whereSql = `WHERE ${where.join(' AND ')}`;

    const total = (await this.ds.query(`SELECT count(*)::int AS n FROM commits ${whereSql}`, params))[0].n;
    const offset = (f.page - 1) * f.pageSize;
    const rows = await this.ds.query(
      `SELECT revision, author, commit_date, message, jsonb_array_length(changed_files) AS changed_count
       FROM commits ${whereSql} ORDER BY revision DESC OFFSET $${params.length + 1} LIMIT $${params.length + 2}`,
      [...params, offset, f.pageSize],
    );
    const items: CommitItem[] = rows.map((r: Record<string, unknown>) => ({
      revision: r.revision as number,
      author: r.author as string,
      date: new Date(r.commit_date as string).toISOString(),
      message: r.message as string,
      changedCount: r.changed_count as number,
    }));

    // 滞后判定 → 回源入队（复用既有管道第④步补 commits）；本次仍返回缓存数据 + asOf（design doc 第 4 节）
    const maxRow = await this.ds.query(`SELECT max(revision) AS m FROM commits WHERE project_id = $1`, [projectId]);
    const maxRev = maxRow[0]?.m ?? null;
    const head = await this.headRev(row);
    let syncing = false;
    if (head !== null && (maxRev === null || maxRev < head)) {
      syncing = true;
      void this.queue.enqueueSync(projectId, 'auto').catch(() => undefined);   // 入队失败不影响本次响应
    }

    const asOfRow = await this.ds.query(
      `SELECT max(created_at) AS t FROM sync_events WHERE project_id = $1 AND kind = 'svn' AND status = 'ok'`, [projectId],
    );
    const asOf = asOfRow[0]?.t ? new Date(asOfRow[0].t as string).toISOString() : null;
    return { total, page: f.page, pageSize: f.pageSize, items, asOf, syncing };
  }

  /** HEAD 判定：60s LRU 缓存；svn/凭据失败 → null（列表降级，永不因 svn 不可达而 5xx） */
  private async headRev(row: Awaited<ReturnType<typeof getProjectRow>>): Promise<number | null> {
    const cached = this.headCache.get(String(row.id));
    if (cached !== undefined) return cached;
    try {
      const auth = decryptProjectAuth(loadPlatformConfig(process.cwd()), row);
      const info = await this.svn.info(row.svn_url, auth);
      this.headCache.set(String(row.id), info.revision);
      return info.revision;
    } catch {
      return null;
    }
  }
}
