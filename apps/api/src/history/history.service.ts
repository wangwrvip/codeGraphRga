import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig, COMMIT_DIFF_ERROR_RETRY_MS } from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { queryAsOf, queryCommitsPage, queryMaxRevision } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { getProjectRow } from '../common/project-row';
import { SyncQueueService } from '../queue/sync-queue.service';
import { CommitDiffQueueService } from '../queue/commit-diff-queue.service';
import { decryptProjectAuth } from './project-auth';
import type { DiffFile } from './diff-parser';
import { LruTtlCache } from './lru-ttl-cache';
import type { CommitFilter, CommitItem, CommitsPage } from './types';

const HEAD_CACHE_LIMIT = 100;
const HEAD_CACHE_TTL_MS = 60_000;   // design doc 第 4 节：head 探测 60s 内存缓存
const HEAD_FAIL_TTL_MS = 15_000;    // 探测失败的负缓存：svn 卡死/不可达时避免每个 /commits 都重新 spawn
const HEAD_PROBE_TIMEOUT_MS = 10_000;   // 不用默认 SVN_TIMEOUT_MS=600s：丢包/卡死的服务器会把读路径拖到 10 分钟
const DIFF_CACHE_LIMIT = 50;
const DIFF_CACHE_TTL_MS = 60_000;   // 热点 rev 的库查询前置缓存（落库命中后仍省一次 SELECT）

@Injectable()
export class HistoryService {
  /** head 探测专用实例：短超时。列表是读路径，不能沿用 diff 的 600s 超时 */
  private readonly svnProbe = new SvnClient({ timeoutMs: HEAD_PROBE_TIMEOUT_MS });
  private readonly headCache = new LruTtlCache<number>(HEAD_CACHE_LIMIT, HEAD_CACHE_TTL_MS);
  private readonly headFailCache = new LruTtlCache<number>(HEAD_CACHE_LIMIT, HEAD_FAIL_TTL_MS);
  private readonly diffCache = new LruTtlCache<DiffFile[]>(DIFF_CACHE_LIMIT, DIFF_CACHE_TTL_MS);

  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly queue: SyncQueueService,
    private readonly diffQueue: CommitDiffQueueService,
  ) {}

  /** 列表：commits 缓存表为事实源（分页 SQL 委托 kb-core queryCommitsPage）；
   *  滞后判定 best-effort，svn 失败一律吞掉 */
  async commits(projectId: number, f: CommitFilter): Promise<CommitsPage> {
    const row = await getProjectRow(this.ds, projectId);
    if (f.from && !/^\d{4}-\d{2}-\d{2}$/.test(f.from)) throw new BadRequestException('from 必须是 YYYY-MM-DD');
    if (f.to && !/^\d{4}-\d{2}-\d{2}$/.test(f.to)) throw new BadRequestException('to 必须是 YYYY-MM-DD');

    const { total, items } = await queryCommitsPage(this.ds, projectId, f);
    const page: CommitItem[] = items.map((r) => ({
      revision: r.revision,
      author: r.author,
      date: r.commitDate,
      message: r.message,
      changedCount: r.changedCount,
    }));

    // 滞后判定 → 回源入队（复用既有管道第④步补 commits）；本次仍返回缓存数据 + asOf（design doc 第 4 节）
    const maxRev = await queryMaxRevision(this.ds, projectId);
    const head = await this.headRev(row);
    let syncing = false;
    if (head !== null && (maxRev === null || maxRev < head)) {
      syncing = true;
      void this.queue.enqueueSync(projectId, 'auto').catch(() => undefined);   // 入队失败不影响本次响应
    }

    const asOf = await queryAsOf(this.ds, projectId);
    return { total, page: f.page, pageSize: f.pageSize, items: page, asOf, syncing };
  }

  /** HEAD 判定：取**项目路径级**最新版本（svn log 最新一条），60s LRU 缓存；svn/凭据失败 → null
   *  （列表降级，永不因 svn 不可达而 5xx）。
   *  不能用 svn info 的 Revision——那是仓库**全局** HEAD：仓库其他目录的提交（真实 FGV100 的
   *  r4157-4160 就不在本分支上）会让 maxRev 永远追不上 HEAD，syncing 恒真且每次读都重复入队。
   *  与 worker 第④步 svn log 的 head 定义保持一致。
   *  探测用短超时实例 + 失败负缓存：svn 不可达时不能让每个读请求都白等一次完整超时。
   *  headRev/LRU/滞后补入队编排留在 api（设计 §3 边界，不进 kb-core）。 */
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

  /** 单提交 diff：svn diff -c rev ≡ -r rev-1:rev（不改 svn-client）；LRU(50,60s) 缓存；失败 503。
   *  path 给定时只回该文件的差异（单文件历史模式的「查看 diff」：整修订落库一次，
   *  不同文件的请求共享同一份落库/缓存，响应时按 path 过滤）。 */
  async commitDiff(projectId: number, rev: number, path?: string): Promise<DiffFile[]> {
    if (!Number.isInteger(rev) || rev < 1) throw new BadRequestException('revision 必须是正整数');
    return this.diffViaStore(projectId, 'rev', rev - 1, rev, path);
  }

  /** 任意两 revision 目录级对比 */
  async compare(projectId: number, from: number, to: number, path?: string): Promise<DiffFile[]> {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) throw new BadRequestException('from/to 必须是非负整数');
    if (from >= to) throw new BadRequestException('from 必须小于 to');
    return this.diffViaStore(projectId, 'range', from, to, path);
  }

  /**
   * diff 的统一取数面：**api 容器 svn 必败（E230001 弱证书族），实时拉是不可用路径**——
   * 与评审页 review_files 同款架构：宿主 worker（commit-diff 队列）拉取落 commit_diffs，
   * api 只读库。三态：
   *   - 落库 status=ok → 200 files（内存 LRU 作热点前置）；
   *   - 落库 status=error 且在冷却窗内 → 503（带 worker 记下的失败原因，窗口外自动重新入队）；
   *   - 未落库/冷却窗外 → 入队并抛 202 {queued:true}，前端轮询本端点到落库完成。
   * path 只过滤响应不过滤落库：入队/落库恒为整修订（jobId 与缓存都以修订区间为键，
   * 同修订内不同文件的单文件请求才能共享一份落库）。
   */
  private async diffViaStore(projectId: number, kind: 'rev' | 'range', from: number, to: number, path?: string): Promise<DiffFile[]> {
    const cacheKey = `${projectId}:${kind}:${from}:${to}`;
    const hit = this.diffCache.get(cacheKey);
    if (hit) return filterByPath(hit, path);
    await getProjectRow(this.ds, projectId);   // 项目不存在 → 404（与列表同口径）

    const rows = await this.ds.query(
      `SELECT status, files, error_text AS err, extract(epoch from fetched_at) AS e
       FROM commit_diffs WHERE project_id = $1 AND kind = $2 AND from_rev = $3 AND to_rev = $4`,
      [projectId, kind, from, to],
    ) as Array<{ status: string; files: DiffFile[]; err: string | null; e: number }>;
    const row = rows[0];

    if (row?.status === 'ok') {
      this.diffCache.set(cacheKey, row.files);
      return filterByPath(row.files, path);
    }
    if (row?.status === 'error') {
      const ageMs = Date.now() - row.e * 1000;
      if (ageMs < COMMIT_DIFF_ERROR_RETRY_MS) {
        throw new HttpException({ reason: `SVN 拉取失败：${row.err ?? '未知原因'}（稍后自动重试）` }, HttpStatus.SERVICE_UNAVAILABLE);
      }
      // 冷却窗外：清掉旧 error 行的势，按未落库重新入队（upsert 覆盖）
    }
    await this.diffQueue.enqueueCommitDiff(projectId, kind, from, to);
    throw new HttpException({ queued: true, reason: '正在从 SVN 拉取 diff（由同步 worker 代拉，通常几秒到几十秒）' },
      HttpStatus.ACCEPTED);
  }
}

/**
 * path 过滤（项目相对路径精确匹配，与 changed_files 后缀反查同坐标系）：
 * commit_diffs 的 files[].path 已由 worker 归一为项目相对，无需再做后缀匹配。
 * 命中空（该修订 changed_files 提及但 diff 无 Index 段的纯属性变更）→ 空数组，
 * 由前端按单文件模式给出「无文本差异」文案。
 */
function filterByPath(files: DiffFile[], path: string | undefined): DiffFile[] {
  if (!path) return files;
  return files.filter((f) => f.path === path);
}
