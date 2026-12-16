import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { ReviewCommentEntity, ReviewEntity, ReviewVerdictEntity } from '@kb/db';
import { visibleProjectIds, type Viewer } from '@kb/kb-core';
import { logWarn, type AiEngine } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';
import { AiReviewQueueService } from '../queue/ai-review-queue.service';
import { aggregate, isDecided, type TransitionTarget } from './state-machine';
import { DEFAULT_REVIEW_PAGE_SIZE, MAX_REVIEW_PAGE_SIZE, REVIEW_TIMEOUT_REMOVER, type ReviewTimeoutRemover } from './types';
import { REVIEW_RESULT_NOTIFIER, type ReviewResultNotifier } from './review-result';
import { reviewVisibleInListSql } from './review-visibility';

/**
 * 列表项（REST 响应形状）：评审行 + `projects.name` + `commits.author`。
 *
 * `author` 取自该 revision 的 `commits` 行；`commits` 行缺失时是空串（评审行存在但没有提交
 * 元数据是种可发生的状态，列表页不该因此整页报错——详情接口才需要严格 500）。
 */
export interface ReviewListItemView {
  id: number;
  projectId: number;
  revision: number;
  status: string;
  assigneeIds: number[];
  aiState: string;
  createdAt: string;
  projectName: string;
  author: string;
}

export interface ReviewsPageView {
  total: number;
  page: number;
  pageSize: number;
  items: ReviewListItemView[];
}

/**
 * 评审状态流转的**唯一出口**（T13 自动建评审、T14 行级评论、T15 前端都从这里走；
 * worker 的超时/通知/AI 链路均不推进 status）。
 *
 * 三件事必须在这一层收口，不能下放给控制器或前端：
 * 1. **权限**：actor 的身份由控制器从 `req.session.userId` 查库传入，本服务不接受任何
 *    请求体维度；收敛为「仅被指派评审人」→ 403（admin 不再有越权定稿权，与非指派同文案，
 *    不泄露角色差异）。
 * 2. **状态合法性与并发**：事务内先**行锁读**（`pessimistic_write`，并发双击在同一条评审上
 *    串行化），再按**固定次序**校验——404（不存在）→ 终态 409（`isDecided`，先于 assignee
 *    校验，已定稿对任何人都只报「状态不允许」）→ 403（非指派）→ 23505（同人重复表态，
 *    唯一约束兜底）→ 聚合。
 * 3. **聚合**：多票共识（`state-machine.aggregate` 纯函数）——逐人一票，任一驳回立即 rejected；
 *    assignee 去重全员 approved 才 approved；表态按与 assignee_ids 的交集计。
 *
 * 副作用纪律：`status` 与 `ai_state` 互不相干——本服务只写 status/decided_at/decided_by，
 * AI 侧（ai_state/ai_engine/ai_error）由 AI 初审链路自己维护。
 */
@Injectable()
export class ReviewsService {
  constructor(
    @Inject(DATA_SOURCE) private readonly ds: DataSource,
    @Inject(REVIEW_TIMEOUT_REMOVER) private readonly removeTimeoutJob: ReviewTimeoutRemover,
    @Inject(REVIEW_RESULT_NOTIFIER) private readonly notifyResult: ReviewResultNotifier,
    private readonly aiQueue: AiReviewQueueService,
  ) {}

  /**
   * 用指定引擎重跑一笔评审的 AI 初审（评审页「重新初审」，admin 专用——权限在控制器判）。
   *
   * 只做三件事：评审存在性、重置 AI 状态、入队。**不在这里碰 status/decided_***（AI 无
   * 状态变更权）；真正跑引擎、替换该引擎旧评论、落回 `ai_state` 都在 worker 的
   * `AiReviewProcessor.run(reviewId, { engine, force })` 里。
   *
   * 重置成 `pending`（`AI_STATES` 没有 running）：页面据此显示「进行中」口径的空态文案，
   * 旧的 `ai_error` 一并清掉——重跑就是为了把上一次的失败翻篇；上一轮分批摘要
   * （`ai_batch`）同样清掉——重跑期间与重跑后提示条不会显示旧一轮的「分 N 批评审」数据。
   */
  async rerunAi(reviewId: number, engine: AiEngine): Promise<{ queued: true; jobId: string }> {
    // OPT-11：项目关闭 AI 初审时直接 400，不重置 ai_state、不投无意义的 AI 任务
    // （否则 worker 立刻落 unavailable，用户只会看到一次莫名其妙的失败）。
    const rows = (await this.ds.query(
      `SELECT r.id, p.ai_review_enabled
         FROM reviews r JOIN projects p ON p.id = r.project_id
        WHERE r.id=$1`,
      [reviewId],
    )) as Array<{ id: number; ai_review_enabled: boolean }>;
    if (!rows[0]) throw new HttpException('评审不存在', HttpStatus.NOT_FOUND);
    if (!rows[0].ai_review_enabled) throw new HttpException('项目未开启 AI 初审', HttpStatus.BAD_REQUEST);
    await this.ds.query(
      `UPDATE reviews SET ai_state='pending', ai_error=NULL, ai_batch=NULL, ai_engine=$2 WHERE id=$1`,
      [reviewId, engine],
    );
    const jobId = await this.aiQueue.enqueueRerun(reviewId, engine);
    return { queued: true, jobId };
  }

  /**
   * 多票共识流转（Design §3）：行锁串行化 → 固定次序校验（404→终态409→403→23505→409）→ 聚合 →
   * 同事务写表态/评论；终态副作用（撤超时 + 结果回流）在提交后、失败只告警。
   *
   * 权限收敛为「仅被指派评审人」：admin 不再有越权定稿权（与普通非指派同文案 403，不泄露角色差异）。
   * 附带 `comment` 时，同一事务里再写一条 `source='human'` 的整体评论
   * （无行级锚点：path/line 均为 NULL，满足 ck_review_comments_anchor）。
   */
  async transition(reviewId: number, actorId: number, to: TransitionTarget, comment?: string): Promise<ReviewEntity> {
    let decided = false;
    const review = await this.ds.transaction(async (mgr) => {
      // 行锁读：并发双击在同一条评审上串行化，23505（同人重复表态）由唯一约束兜底
      const row = await mgr.findOne(ReviewEntity, {
        where: { id: reviewId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!row) throw new HttpException('评审不存在', HttpStatus.NOT_FOUND);
      // 终态先于 assignee 校验：对已定稿的评审，任何人都只看到「状态不允许」（无表态落库）
      if (isDecided(row.status)) throw new HttpException('状态不允许该流转', HttpStatus.CONFLICT);
      const assigneeIds: number[] = row.assigneeIds ?? [];
      if (!assigneeIds.includes(actorId)) throw new HttpException('仅被指派评审人可操作', HttpStatus.FORBIDDEN);
      try {
        await mgr.insert(ReviewVerdictEntity, { reviewId, userId: actorId, verdict: to });
      } catch (e) {
        // 唯一约束冲突：typeorm 会包一层 QueryFailedError，code 可能在自身或 driverError 上（与 subscriptions 同款）
        const err = e as { code?: string; driverError?: { code?: string } };
        if (err.code === '23505' || err.driverError?.code === '23505') {
          throw new HttpException('已表态过，不可重复表态', HttpStatus.CONFLICT);
        }
        throw e;
      }
      // 聚合口径（state-machine.aggregate）：表态按与 assignee_ids 的交集计，防指派变动后的口径漂移
      const verdictRows = (await mgr.query(
        `SELECT user_id, verdict FROM review_verdicts WHERE review_id = $1 AND user_id = ANY($2)`,
        [reviewId, assigneeIds],
      )) as Array<{ user_id: number; verdict: 'approved' | 'rejected' }>;
      const agg = aggregate({
        status: row.status,
        assigneeIds,
        verdicts: verdictRows.map((v) => ({ userId: v.user_id, verdict: v.verdict })),
      });
      const patch: Partial<ReviewEntity> = { status: agg.status };
      if (agg.decided) {
        patch.decidedAt = new Date();
        patch.decidedBy = actorId;
      }
      await mgr.update(ReviewEntity, { id: reviewId }, patch);
      decided = agg.decided;
      const body = comment?.trim();
      if (body) {
        await mgr.insert(ReviewCommentEntity, { reviewId, body, authorId: actorId, source: 'human' });
      }
      // 回读一次再返回：响应体是 DB 的真实终态（也保证形状是 camelCase 的实体而非裸行）
      return (await mgr.findOne(ReviewEntity, { where: { id: reviewId } })) as ReviewEntity;
    });

    // 到达终态才做副作用：撤超时提醒 + 结果回流。放在事务提交之后：这是外部副作用，
    // 不该占着行锁；失败也不能回滚已经成立的评审结论（否则调用方收到 5xx 却已落库，
    // 重试还会撞 409），removeTimeout/publishResult 内部各自 warn-only。
    if (decided) {
      await this.removeTimeout(review);
      await this.publishResult(review);
    }
    return review;
  }

  /**
   * 评审列表（T15 前端列表页的数据源）：过滤 + 分页 + 按 revision 倒序。
   *
   * **权限口径**：登录即可读（控制器不加 `@Roles`）。`mine=true` 是**当前登录用户**
   * 的待办过滤（`assignee_ids @> ARRAY[me]`），`me` 由控制器从 `req.session.userId` 传入——
   * 查询串里没有用户 id，所以这不是「查别人的待办」的入口。
   *
   * 可见性（review-delegation）：未转派评审按可见项目集过滤（现状逐字保留）；**转派过的评审**
   * 只对历任转派人 ∪ 当前评审人 ∪ admin 可见，不再叠加项目白名单——片段见
   * `reviewVisibleInListSql`，与详情页 `canViewReview` 是同一条规则的 SQL 形态。admin 不拼片段。
   *
   * 两处容易写错的地方在这里一次性收口：
   * 1. **`%` 与 `_` 不是特殊字符**：这是「零个或多个任意字符」的过滤（子串匹配），不是 LIKE 模式，
   *    所以 `mine`/`status`/`projectId` 一律走参数化数组，不做转义。
   * 2. **`total` 必须是过滤后的总数**，不能复用当前页条数（`items.length`）：前端翻页器要的是
   *    总数，把它算成当前页长度会让第二页往后永远只有一页。COUNT 与明细用**同一份 WHERE**，
   *    所以把条件与参数拼在一个数组里，避免两处 conditions 漂移。
   */
  async list(input: {
    actorId: number;
    projectId?: number;
    status?: string;
    mine?: boolean;
    page?: number;
    pageSize?: number;
    viewer?: Viewer;
  }): Promise<ReviewsPageView> {
    const page = clampInt(input.page, 1, Number.MAX_SAFE_INTEGER, 1);
    const pageSize = clampInt(input.pageSize, 1, MAX_REVIEW_PAGE_SIZE, DEFAULT_REVIEW_PAGE_SIZE);

    // group-project-access：user 按可见项目集过滤（design §4.2）。可见集为空**不再免查库**：
    // 转派评审对参与人不叠加项目白名单（被转派人事后被移出白名单仍要能在列表里找到它），
    // 空集 `= ANY('{}')` 让未转派评审自然全部落空，剩下的只会是参与人身份命中的转派评审。
    let visible: number[] | null = null;
    if (input.viewer && input.viewer.role !== 'admin') {
      visible = await visibleProjectIds(this.ds, input.viewer);
    }

    const cond: string[] = [];
    const params: unknown[] = [];
    if (input.projectId !== undefined) {
      params.push(input.projectId);
      cond.push(`r.project_id = $${params.length}`);
    }
    if (visible !== null) {
      params.push(visible);
      const projectParam = `$${params.length}`;
      params.push(input.actorId);
      // review-delegation：未转派评审沿用可见项目集；转派过的评审改按参与关系（不再叠加项目白名单）
      cond.push(reviewVisibleInListSql('r', projectParam, `$${params.length}`));
    }
    if (input.status) {
      params.push(input.status);
      cond.push(`r.status = $${params.length}`);
    }
    if (input.mine) {
      // 参数化数组：`@>`（数组包含）在驱动里要显式给类型，`::int[]` 让 PG 不必猜
      params.push([input.actorId]);
      cond.push(`r.assignee_ids @> $${params.length}::int[]`);
    }
    const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';

    // SELECT 用裸 query() 是安全面（返回的是行数组，不是 UPDATE/DELETE 的 [rows, rowCount] 二元组）
    const totalRows = (await this.ds.query(
      `SELECT count(*)::int AS total FROM reviews r ${where}`,
      params,
    )) as Array<{ total: number }>;

    const rows = (await this.ds.query(
      `SELECT r.id, r.project_id, r.revision, r.status, r.assignee_ids, r.ai_state, r.created_at,
              p.name AS project_name, c.author AS author
       FROM reviews r
       JOIN projects p ON p.id = r.project_id
       LEFT JOIN commits c ON c.project_id = r.project_id AND c.revision = r.revision
       ${where}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, (page - 1) * pageSize],
    )) as Record<string, unknown>[];

    return {
      total: totalRows[0]?.total ?? 0,
      page,
      pageSize,
      items: rows.map((r) => toListItem(r)),
    };
  }

  private async removeTimeout(review: ReviewEntity): Promise<void> {
    try {
      await this.removeTimeoutJob(review);
    } catch (e) {
      logWarn('reviews', `移除 review-timeout 失败（评审 ${review.id}）：${(e as Error).message}`);
    }
  }

  /**
   * 结果回流：把「通知提交人」这件事投给 worker（`NotifyJobData.direct`）。
   *
   * 与移除超时任务同款地放在事务之后、失败只告警：站内信/渠道都是外部副作用，不该占用行锁，
   * 更不该因为通知没发出去就把一次已经成立的评审结论回滚掉。
   */
  private async publishResult(review: ReviewEntity): Promise<void> {
    try {
      await this.notifyResult(review);
    } catch (e) {
      logWarn('reviews', `评审结果回流失败（评审 ${review.id}）：${(e as Error).message}`);
    }
  }
}

/** 列表行的视图映射（`commits` LEFT JOIN 未命中时 author 给空串，而不是 null：列宽固定，前端少一个分支） */
function toListItem(r: Record<string, unknown>): ReviewListItemView {
  return {
    id: r.id as number,
    projectId: r.project_id as number,
    revision: r.revision as number,
    status: r.status as string,
    assigneeIds: (r.assignee_ids ?? []) as number[],
    aiState: r.ai_state as string,
    createdAt: new Date(r.created_at as string).toISOString(),
    projectName: (r.project_name ?? '') as string,
    author: (r.author ?? '') as string,
  };
}

/** 把可能来自查询串的数字夹到合法区间（DTO 已校验过，这里是服务被直接调用时的兜底） */
function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}
