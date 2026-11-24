import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { loadPlatformConfig, COMMIT_DIFF_ERROR_RETRY_MS } from '@kb/shared';
import { SvnClient } from '@kb/svn-client';
import { queryAsOf, queryCommitsPage, queryMaxRevision, type Viewer } from '@kb/kb-core';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { canViewReview, reviewVisibleInProjectSql } from '../reviews/review-visibility';
import { getProjectRow } from '../common/project-row';
import { SyncQueueService } from '../queue/sync-queue.service';
import { CommitDiffQueueService } from '../queue/commit-diff-queue.service';
import { CommitReviewQueueService } from '../queue/commit-review-queue.service';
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
    private readonly reviewQueue: CommitReviewQueueService,
  ) {}

  /** 列表：commits 缓存表为事实源（分页 SQL 委托 kb-core queryCommitsPage）；
   *  滞后判定 best-effort，svn 失败一律吞掉。
   *  `viewer`（review-delegation）：转派过的评审只对参与人回 reviewId，非参与人的行与「未加入评审」同形。 */
  async commits(projectId: number, f: CommitFilter, viewer?: Viewer): Promise<CommitsPage> {
    const row = await getProjectRow(this.ds, projectId);
    if (f.from && !/^\d{4}-\d{2}-\d{2}$/.test(f.from)) throw new BadRequestException('from 必须是 YYYY-MM-DD');
    if (f.to && !/^\d{4}-\d{2}-\d{2}$/.test(f.to)) throw new BadRequestException('to 必须是 YYYY-MM-DD');

    const { total, items } = await queryCommitsPage(this.ds, projectId, f);
    // 该页各行已有的评审 id（历史页「加入评审」的行内状态源）：一次有界查询（≤pageSize 个
    // revision）走 ux_reviews_project_revision 索引。queryCommitsPage 在 kb-core（api/mcp
    // 共用），评审状态是 history 专属的展示面，不进 kb-core。
    // admin / 未给 viewer 不拼可见性片段（项目守卫已过，未转派评审恒可见）。
    const actorId = viewer && viewer.role !== 'admin' ? viewer.id : null;
    const reviewParams: unknown[] = [projectId, items.map((r) => r.revision)];
    if (actorId !== null) reviewParams.push(actorId);
    const reviewRows = items.length > 0
      ? ((await this.ds.query(
        `SELECT r.revision, r.id FROM reviews r
          WHERE r.project_id = $1 AND r.revision = ANY($2)
            ${actorId === null ? '' : `AND ${reviewVisibleInProjectSql('r', '$3')}`}`,
        reviewParams,
      )) as Array<{ revision: number; id: number }>)
      : [];
    const reviewIds = new Map(reviewRows.map((r) => [r.revision, r.id]));
    // 定制反查（customization-ledger 扩展）：历史页「定制」列的数据源。与 reviewIds 同款
    // 有界批查（≤pageSize 个 revision）走 ix_customization_revisions_project_rev。
    const customRows = items.length > 0
      ? ((await this.ds.query(
        `SELECT r.revision, c.id, c.custom_id, c.models, to_char(c.custom_date,'YYYY-MM-DD') AS custom_date
         FROM customization_revisions r JOIN customizations c ON c.id = r.customization_id
         WHERE r.project_id = $1 AND r.revision = ANY($2) ORDER BY r.revision DESC, c.id`,
        [projectId, items.map((r) => r.revision)],
      )) as Array<{ revision: number; id: number; custom_id: string; models: string[]; custom_date: string }>)
      : [];
    const customsByRev = new Map<number, Array<{ id: number; customId: string; models: string[]; customDate: string }>>();
    for (const cr of customRows) {
      const list = customsByRev.get(cr.revision) ?? [];
      list.push({ id: cr.id, customId: cr.custom_id, models: cr.models ?? [], customDate: cr.custom_date });
      customsByRev.set(cr.revision, list);
    }
    const page: CommitItem[] = items.map((r) => ({
      revision: r.revision,
      author: r.author,
      date: r.commitDate,
      message: r.message,
      changedCount: r.changedCount,
      reviewId: reviewIds.get(r.revision) ?? null,
      customizations: customsByRev.get(r.revision) ?? [],
    }));

    // 滞后判定 → 回源入队（复用既有管道第④步补 commits）；本次仍返回缓存数据 + asOf（design doc 第 4 节）
    const maxRev = await queryMaxRevision(this.ds, projectId);
    const head = await this.headRev(row);
    let syncing = false;
    // project-disable（D9）：停用项目不做滞后回源——这是第四条入队路径（读路径）。
    // row 来自 getProjectRow（SELECT p.*），disabled_at 已在行里，零额外查询。
    if (!row.disabled_at && head !== null && (maxRev === null || maxRev < head)) {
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

  /**
   * 历史页「加入评审」：把一个已同步的 revision 手动挂进评审任务列表。
   * 不在 api 直接建评审——建评审的整套副作用（路由指派、变更文件落库要拉 svn diff、
   * 超时提醒、AI 初审入队）都在 worker（api 容器 svn 必败 E230001），所以只构造
   * manual 批次投进 commit-review 队列，由 ReviewProcessor.runBatch 走与自动评审
   * **完全同款**的流程（manual 标记只是让它跳过 auto_review 开关闸）。
   *
   * 幂等三态：
   *   - 该 revision 已有评审 → 200 { reviewId, existed: true }（短路，不入队）；
   *   - commits 行不存在（尚未同步）→ 404；
   *   - 未有评审 → 入队 + 抛 202 { queued: true }（前端轮询列表接口等 reviewId 出现）。
   *
   * review-delegation：转派过的评审对非参与人不可见——已有的评审 id **不回给非参与人**，
   * 也不替非参与人入队重放评审流程（worker 的补偿路径会给当前评审人补发指派通知），
   * 而是按「已提交」回应但不入队，与「尚未加入」同形，不泄露存在性。
   */
  async requestReview(projectId: number, rev: number, viewer?: Viewer): Promise<{ reviewId: number; existed: true }> {
    if (!Number.isInteger(rev) || rev < 1) throw new BadRequestException('revision 必须是正整数');
    await getProjectRow(this.ds, projectId);   // 项目不存在 → 404（与列表同口径）

    const known = await this.ds.query(
      `SELECT 1 AS ok FROM commits WHERE project_id = $1 AND revision = $2`,
      [projectId, rev],
    ) as Array<{ ok: number }>;
    if (known.length === 0) throw new NotFoundException('该修订尚未同步进知识库，无法加入评审');

    const rows = await this.ds.query(
      `SELECT id FROM reviews WHERE project_id = $1 AND revision = $2`,
      [projectId, rev],
    ) as Array<{ id: number }>;
    const existing = rows[0]?.id ?? null;
    const queued = (): never => {
      throw new HttpException(
        { queued: true, reason: '评审任务已提交，正在按提交评审流程创建（含指派与 AI 初审），稍后刷新查看' },
        HttpStatus.ACCEPTED,
      );
    };
    if (existing !== null) {
      if (!viewer || (await canViewReview(this.ds, viewer, existing))) return { reviewId: existing, existed: true };
      return queued();
    }

    await this.reviewQueue.enqueueManualReview(projectId, rev);
    return queued();
  }

  /** 单提交 diff：svn diff -c rev ≡ -r rev-1:rev（不改 svn-client）；LRU(50,60s) 缓存；失败 503。
   *  path 给定时只拉该文件/子目录的 diff（子路径级落库，大修订秒级回；整修订行已 ok 时
   *  仍复用它按 path 过滤——见 diffViaStore）。 */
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
   *
   * path 给定时是**子路径级拉取**（不是只过滤响应）：大修订（几千文件）下整修订拉取必超时，
   * svn diff 原生支持对 `${svnUrl}/${path}` 子树（文件或目录）做 diff，秒级回。两形态的行
   * 各自独立落库（path 列 ''=整修订）：整修订行 ok 仍优先复用（既有落库不浪费、信息全），
   * 子路径行只装该子树；**整修订行的 error 不挡子路径请求**（整修订常因体积超限失败，
   * 子树反而拉得动），反之子路径行冷却窗内照常 503 限流。
   */
  private async diffViaStore(projectId: number, kind: 'rev' | 'range', from: number, to: number, path?: string): Promise<DiffFile[]> {
    const sub = path?.replace(/^\/+|\/+$/g, '') ?? '';
    const cacheKey = `${projectId}:${kind}:${from}:${to}:${sub}`;
    const hit = this.diffCache.get(cacheKey);
    if (hit) return filterByPath(hit, sub || undefined);
    await getProjectRow(this.ds, projectId);   // 项目不存在 → 404（与列表同口径）

    const rows = await this.ds.query(
      `SELECT path, status, files, error_text AS err, extract(epoch from fetched_at) AS e
       FROM commit_diffs WHERE project_id = $1 AND kind = $2 AND from_rev = $3 AND to_rev = $4 AND path IN ('', $5)`,
      [projectId, kind, from, to, sub],
    ) as Array<{ path: string; status: string; files: DiffFile[]; err: string | null; e: number }>;
    const full = rows.find((r) => r.path === '');
    const scoped = sub ? rows.find((r) => r.path === sub) : undefined;

    if (full?.status === 'ok') {
      this.diffCache.set(cacheKey, full.files);
      return filterByPath(full.files, sub || undefined);
    }
    if (scoped?.status === 'ok') {
      this.diffCache.set(cacheKey, scoped.files);
      return scoped.files;   // 子路径行的 files 本就只含该子树，无需再过滤
    }
    // 冷却限流行：无 path 时看整修订行（既有语义）；有 path 时只看子路径行（整修订的
    // 失败——如超 64MB 上限——不能连累单文件请求，子树自己重试自己冷却）
    const cooldown = sub ? scoped : full;
    if (cooldown?.status === 'error') {
      const ageMs = Date.now() - cooldown.e * 1000;
      if (ageMs < COMMIT_DIFF_ERROR_RETRY_MS) {
        throw new HttpException({ reason: `SVN 拉取失败：${cooldown.err ?? '未知原因'}（稍后自动重试）` }, HttpStatus.SERVICE_UNAVAILABLE);
      }
      // 冷却窗外：清掉旧 error 行的势，按未落库重新入队（upsert 覆盖）
    }
    await this.diffQueue.enqueueCommitDiff(projectId, kind, from, to, sub || undefined);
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
