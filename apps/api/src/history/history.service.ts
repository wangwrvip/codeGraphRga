import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig } from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow } from '../common/project-row';
import { SyncQueueService } from '../queue/sync-queue.service';
import { decryptProjectAuth } from './project-auth';
import { parseUnifiedDiff, type DiffFile } from './diff-parser';
import { LruTtlCache } from './lru-ttl-cache';
import type { CommitFilter, CommitItem, CommitsPage } from './types';

const HEAD_CACHE_LIMIT = 100;
const HEAD_CACHE_TTL_MS = 60_000;   // design doc 第 4 节：head 探测 60s 内存缓存
const HEAD_FAIL_TTL_MS = 15_000;    // 探测失败的负缓存：svn 卡死/不可达时避免每个 /commits 都重新 spawn
const HEAD_PROBE_TIMEOUT_MS = 10_000;   // 不用默认 SVN_TIMEOUT_MS=600s：丢包/卡死的服务器会把读路径拖到 10 分钟
const DIFF_CACHE_LIMIT = 50;
const DIFF_CACHE_TTL_MS = 60_000;   // design doc 第 4 节：diff -c LRU 50 条 × 60s

@Injectable()
export class HistoryService {
  private readonly svn = new SvnClient();
  /** head 探测专用实例：短超时。列表是读路径，不能沿用 diff 的 600s 超时 */
  private readonly svnProbe = new SvnClient({ timeoutMs: HEAD_PROBE_TIMEOUT_MS });
  private readonly headCache = new LruTtlCache<number>(HEAD_CACHE_LIMIT, HEAD_CACHE_TTL_MS);
  private readonly headFailCache = new LruTtlCache<number>(HEAD_CACHE_LIMIT, HEAD_FAIL_TTL_MS);
  private readonly diffCache = new LruTtlCache<DiffFile[]>(DIFF_CACHE_LIMIT, DIFF_CACHE_TTL_MS);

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

  /** HEAD 判定：取**项目路径级**最新版本（svn log 最新一条），60s LRU 缓存；svn/凭据失败 → null
   *  （列表降级，永不因 svn 不可达而 5xx）。
   *  不能用 svn info 的 Revision——那是仓库**全局** HEAD：仓库其他目录的提交（真实 FGV100 的
   *  r4157-4160 就不在本分支上）会让 maxRev 永远追不上 HEAD，syncing 恒真且每次读都重复入队。
   *  与 worker 第④步 svn log 的 head 定义保持一致。
   *  探测用短超时实例 + 失败负缓存：svn 不可达时不能让每个读请求都白等一次完整超时。 */
  private async headRev(row: Awaited<ReturnType<typeof getProjectRow>>): Promise<number | null> {
    const key = String(row.id);
    const cached = this.headCache.get(key);
    if (cached !== undefined) return cached;
    if (this.headFailCache.get(key) !== undefined) return null;   // 近期探测失败 → 直接按降级处理
    try {
      const auth = decryptProjectAuth(loadPlatformConfig(process.cwd()), row);
      const entries = await this.svnProbe.log(row.svn_url, { limit: 1 }, auth);
      const head = entries[0]?.revision;
      if (head === undefined) { this.headFailCache.set(key, 1); return null; }
      this.headCache.set(key, head);
      return head;
    } catch {
      this.headFailCache.set(key, 1);
      return null;
    }
  }

  /** 单提交 diff：svn diff -c rev ≡ -r rev-1:rev（不改 svn-client）；LRU(50,60s) 缓存；失败 503 */
  async commitDiff(projectId: number, rev: number): Promise<DiffFile[]> {
    if (!Number.isInteger(rev) || rev < 1) throw new BadRequestException('revision 必须是正整数');
    const key = `${projectId}:${rev}`;
    const hit = this.diffCache.get(key);
    if (hit) return hit;
    const row = await getProjectRow(this.ds, projectId);
    const parsed = await this.svnDiffParsed(row, rev - 1, rev);
    this.diffCache.set(key, parsed);
    return parsed;
  }

  /** 任意两 revision 目录级对比：不缓存（design doc 第 4 节） */
  async compare(projectId: number, from: number, to: number): Promise<DiffFile[]> {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) throw new BadRequestException('from/to 必须是非负整数');
    if (from >= to) throw new BadRequestException('from 必须小于 to');
    const row = await getProjectRow(this.ds, projectId);
    return this.svnDiffParsed(row, from, to);
  }

  /** svn diff + 解析 + 统一降级：svn/凭据失败 → 503 { reason: 'svn 不可达' }
   *  URL diff 的 Index 路径相对仓库根（如 'trunk/a.txt'）——按 svn_url 的路径成分剥离为项目相对路径。 */
  private async svnDiffParsed(row: Awaited<ReturnType<typeof getProjectRow>>, from: number, to: number): Promise<DiffFile[]> {
    try {
      const auth = decryptProjectAuth(loadPlatformConfig(process.cwd()), row);
      const stdout = await this.svn.diff(row.svn_url, from, to, auth);
      const files = parseUnifiedDiff(stdout);
      let repoRoot = '';
      let projectSub = '';
      try {
        const u = new URL(row.svn_url);
        const pathname = decodeURIComponent(u.pathname).replace(/\/+$/, '');
        const cut = pathname.lastIndexOf('/');
        repoRoot = cut > 0 ? pathname.slice(0, cut) : '';
        projectSub = cut > 0 ? pathname.slice(cut + 1) : '';
      } catch { /* 非 URL 形态跳过剥离 */ }
      for (const f of files) {
        let rel = f.path;
        if (repoRoot && rel.startsWith(repoRoot + '/')) rel = rel.slice(repoRoot.length + 1);
        if (projectSub && rel.startsWith(projectSub + '/')) rel = rel.slice(projectSub.length + 1);
        f.path = rel;
      }
      return files;
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw new HttpException({ reason: 'svn 不可达' }, HttpStatus.SERVICE_UNAVAILABLE);
    }
  }
}

