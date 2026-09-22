import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { toProjectRelativePath, type DiffFile, type DiffHunk } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { HistoryService } from '../history/history.service';

/** 列表行：review_files 元数据（不含 hunks——2059 文件的评审不许在列表页把 hunks 拖回来） */
export interface ReviewFileItem {
  path: string;
  additions: number;
  deletions: number;
  /** svn 打了二进制标记（无 hunks，页面显示「二进制文件」） */
  isBinary: boolean;
  /** 单文件超 256KB：尾部 hunk 被丢，±N 计数仍全量 */
  isTruncated: boolean;
  /** 单评审总预算（32MB）耗尽：只存了元数据 */
  skipped: boolean;
  /** review_files 有行；false = 仅 commits.changed_files 提及（纯属性变更等，无文本差异） */
  stored: boolean;
}

export interface ReviewFilesView {
  /** review_files 实际行数（changed-only 的并集行不计入） */
  stored: number;
  /** 浏览页链接用的两级 slug（工作副本现状，非评审版本） */
  productSlug: string;
  projectSlug: string;
  files: ReviewFileItem[];
}

/** 单文件视图：DiffFile + 落库时的三个状态位 */
export type ReviewFileDiffView = DiffFile & {
  isBinary: boolean;
  isTruncated: boolean;
  skipped: boolean;
};

/**
 * 评审变更文件的读取面（GET /reviews/:id/files、GET /reviews/:id/file-diff）。
 *
 * 为什么读库而不是实时拉 svn：api 容器（Alpine svn 1.14.5 + openssl 3）对弱证书 SVN 服务器
 * 必败 E230001（实测），而 worker 部署在宿主（svn 可通）、建评审时已把 diff 按文件落进
 * review_files——api 此后**只读库**。库存 miss 的回退路径仍走 HistoryService.commitDiff
 * （file:// 临时仓库、或将来换了可直连的服务器时它就是主路径），503 语义与旧 diff 端点一致。
 *
 * 登录可读（不加 @Roles，与 reviews 控制器同口径）；评审不存在 → 404。
 */
@Injectable()
export class ReviewFilesService {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    private readonly history: HistoryService,
  ) {}

  /**
   * 变更文件列表：review_files（ORDER BY id，落库序）∪ commits.changed_files（归一成项目相对）。
   * 取并集的原因：`svn log` 的 changed_files 是「这版动了哪些路径」的完整清单，而 diff 输出
   * 对纯属性变更等形态可能没有 Index 段（落不进 review_files）——只回库存会让评审页的
   * 文件清单缺行。仅 changed_files 有的行 stored=false，前端标「无文本差异」。
   * commits 行缺失（未同步/被清理）时 changed_files 为空数组，列表退化为纯库存——
   * 列表是可降级段，不 500（与详情页 changedFiles 缺行即 500 的口径刻意区分）。
   */
  async files(reviewId: number): Promise<ReviewFilesView> {
    const rows = (await this.ds.query(
      `SELECT r.project_id, r.revision, p.svn_url, p.slug AS project_slug, pr.slug AS product_slug
         FROM reviews r
         JOIN projects p ON p.id = r.project_id
         JOIN products pr ON pr.id = p.product_id
        WHERE r.id = $1`,
      [reviewId],
    )) as Array<{
      project_id: number;
      revision: number;
      svn_url: string;
      project_slug: string;
      product_slug: string;
    }>;
    const head = rows[0];
    if (!head) throw new NotFoundException('评审不存在');

    const storedRows = (await this.ds.query(
      `SELECT path, additions, deletions, is_binary, is_truncated, skipped
         FROM review_files WHERE review_id = $1 ORDER BY id`,
      [reviewId],
    )) as Array<{
      path: string;
      additions: number;
      deletions: number;
      is_binary: boolean;
      is_truncated: boolean;
      skipped: boolean;
    }>;

    const commitRows = (await this.ds.query(
      `SELECT changed_files FROM commits WHERE project_id = $1 AND revision = $2`,
      [head.project_id, head.revision],
    )) as Array<{ changed_files: string[] | null }>;

    // Map 按插入序：库存行（落库序）在前，changed-only 行在后——点击切换 diff 时序号稳定
    const byPath = new Map<string, ReviewFileItem>();
    for (const r of storedRows) {
      byPath.set(r.path, {
        path: r.path,
        additions: r.additions,
        deletions: r.deletions,
        isBinary: r.is_binary,
        isTruncated: r.is_truncated,
        skipped: r.skipped,
        stored: true,
      });
    }
    for (const raw of commitRows[0]?.changed_files ?? []) {
      const rel = toProjectRelativePath(head.svn_url, raw);
      if (!byPath.has(rel)) {
        byPath.set(rel, {
          path: rel,
          additions: 0,
          deletions: 0,
          isBinary: false,
          isTruncated: false,
          skipped: false,
          stored: false,
        });
      }
    }

    return {
      stored: storedRows.length,
      productSlug: head.product_slug,
      projectSlug: head.project_slug,
      files: [...byPath.values()],
    };
  }

  /**
   * 单文件 diff：按 path 寻址（review_files 的 UNIQUE(review_id,path) 保证可寻址；回退数据
   * 没有 fileId 之外的稳定 id，path 就是两端共同的主键）。命中库存直返——**不碰 svn**，
   * 这是评审页在 api 容器 svn 不可达环境下仍能出 diff 的关键路径。未命中回退实时拉取
   * （HistoryService.commitDiff：LRU + SvnUnreachableError→503 语义不变），回退也找不到
   * （纯属性变更没有 Index 段）→ 404。
   */
  async fileDiff(reviewId: number, path: string): Promise<ReviewFileDiffView> {
    const rows = (await this.ds.query(`SELECT project_id, revision FROM reviews WHERE id = $1`, [
      reviewId,
    ])) as Array<{ project_id: number; revision: number }>;
    const review = rows[0];
    if (!review) throw new NotFoundException('评审不存在');

    const hit = (await this.ds.query(
      `SELECT additions, deletions, is_binary, is_truncated, skipped, hunks
         FROM review_files WHERE review_id = $1 AND path = $2`,
      [reviewId, path],
    )) as Array<{
      additions: number;
      deletions: number;
      is_binary: boolean;
      is_truncated: boolean;
      skipped: boolean;
      hunks: DiffHunk[];
    }>;
    const f = hit[0];
    if (f) {
      return {
        path,
        additions: f.additions,
        deletions: f.deletions,
        hunks: f.hunks,
        isBinary: f.is_binary,
        isTruncated: f.is_truncated,
        skipped: f.skipped,
      };
    }

    // 回退实时：老评审（迁移前建的）或当次落库失败。commitDiff 返回的 path 已由
    // svnDiffParsed 归一成项目相对（与 review_files.path 同口径），可直接全等比对
    const files = await this.history.commitDiff(review.project_id, review.revision);
    const found = files.find((x) => x.path === path);
    if (!found) throw new NotFoundException('该文件在此评审中无文本差异');
    return { ...found, isBinary: false, isTruncated: false, skipped: false };
  }
}
