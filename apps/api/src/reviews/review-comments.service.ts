import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { ReviewCommentEntity } from '@kb/db';
import { FINDING_SEVERITIES, toProjectRelativePath, type AiBatchSummary, type CommitImpact, type FindingSeverity } from '@kb/shared';
import { DATA_SOURCE } from '../bootstrap/data-source.provider';

/**
 * 评论的对外形状（REST 响应即此结构；`authorName` 由 `users` JOIN 得来）。
 *
 * 与实体分开的原因：实体是 DB 行（snake_case 列名、`authorId` 只有 id），而前端要显示的是
 * 「谁在什么时候说了什么」。把 JOIN 结果并进实体类型会让实体不再是「一行表数据」，
 * 也会诱使别处直接在实体上挂派生字段。
 */
export interface ReviewCommentView {
  id: number;
  path: string | null;
  line: number | null;
  body: string;
  authorId: number | null;
  /** AI 评论为 null：`review_comments.author_id` 为 NULL 且没有可 JOIN 的用户行 */
  authorName: string | null;
  source: 'human' | 'ai';
  engine: string | null;
  createdAt: string;
}

/**
 * 评审详情的逐人表态视图（多票共识，task 1.3）：一行 = 一个评审人的已落票结论。
 * `username` 经 LEFT JOIN users 得来（用户被删号时为 null，表态行本身仍要透出）。
 */
export interface ReviewVerdictView {
  userId: number;
  username: string | null;
  verdict: 'approved' | 'rejected';
  decidedAt: string;
}

/** 评审详情的指派名单视图：按用户 id 升序，JOIN users 补用户名（Task 4.1 web api.ts 按此镜像） */
export interface ReviewAssigneeView { id: number; username: string }

/**
 * 评审对应的提交元数据（review-detail-ux）：作者 / 提交时间 / 提交说明。
 *
 * 只取库内 `commits` 缓存，不在请求路径实时调用 svn；`commits` 缺行时整块为 `null`，
 * 与「修订存在但没有可展示的提交说明」是同一件事，前端按「暂无提交信息」降级。
 */
export interface ReviewCommitView { author: string; date: string; message: string }

/**
 * 评审详情（评审页首屏一次拿全，省掉前端三次往返）。
 *
 * `changedFiles` 取自 `commits.changed_files` 并按项目 `svn_url` 归一为项目相对路径（OPT-06），
 * `impact` 取自 `commits.impact`——**未计算时为 `null`**，与 `/impact` 接口合成的
 * `{level:'unavailable', reason:'尚未计算'}` 是两种不同语义（这里要能区分「没算」与「算了但算不出来」），
 * 所以不在这里套那层合成。
 */
export interface ReviewDetailView {
  review: {
    id: number;
    projectId: number;
    revision: number;
    status: string;
    assigneeIds: number[];
    defaultReviewerIds: number[] | null;
    createdAt: string;
    decidedAt: string | null;
    decidedBy: number | null;
    aiState: string;
    aiEngine: string | null;
    aiError: string | null;
    aiBatch: AiBatchSummary | null;
  };
  changedFiles: string[];
  /**
   * 落库的 `commits.impact` 原样透出；**未计算时为 `null`**。
   *
   * 用 `CommitImpact | null` 而不是 `unknown`：这是 T15 前端要消费的响应契约，
   * `unknown`（`unknown | null` 在 TS 里就是塌缩成 `unknown`）等于对该字段放弃类型，
   * 「没算」与「算了但算不出来」的区分在类型层会消失。类型来自既有导出
   * （`packages/shared/src/impact.ts`，`/impact` 接口已在用同一类型）。
   */
  impact: CommitImpact | null;
  /** 逐人表态进度（review_verdicts，created_at 升序）：评审页「谁已表态、什么结论」 */
  verdicts: ReviewVerdictView[];
  /** 当前指派名单（按用户 id 升序，补用户名；查询 ORDER BY id 与之一致） */
  assignees: ReviewAssigneeView[];
  /** 本次提交的作者 / 时间 / 说明；`commits` 缺行时为 null（页面降级，不报 5xx） */
  commit: ReviewCommitView | null;
}

/**
 * AI 初审判定（findings）的入参形状。
 *
 * 与 **T17 将交付的 `Finding`（`packages/shared/src/ai.ts`）结构等价** —— 字段一一对应
 * （`path` / `line` / `severity` / `message` / `evidence?`），因此 **T19 可以直接把
 * `Finding[]` 传进来**，无需转换。
 *
 * 本任务不预先定义 `packages/shared/src/ai.ts`：那会让 T17 变成重复定义（同一类型两处声明，
 * 必然漂移）。T17 落地后本类型可改为直接引用 `@kb/shared` 的 `Finding`，**不必强求本任务提前引入**。
 *
 * `severity` 用 `@kb/shared` 已导出的 `FINDING_SEVERITIES` / `FindingSeverity`，
 * 不自造字符串字面量——引擎扩了等级这里跟着走。
 */
export interface ReviewFindingInput {
  path?: string | null;
  line?: number | null;
  severity: FindingSeverity;
  message: string;
  evidence?: string;
}

/** 人工评论的入参；身份（作者）**不在**这里——由调用方从 `req.session.userId` 传入 */
export interface ReviewCommentInput {
  path?: string | null;
  line?: number | null;
  body: string;
}

const MAX_BODY = 4000;

/**
 * 行级评论的读写服务。
 *
 * 三条纪律（与 T12 的 `ReviewsService` 同款口径）：
 *
 * 1. **状态无关**：`addHuman` / `addAi` **都不调用 `transition()`**，不改 `review.status`，
 *    也不碰 `ai_state`。设计 §4.2 的「首次评论可触发 pending→reviewing」是**显式流转**
 *    （评审人点「开始评审」）的职责，已在 T12 的 `transition()` 里，不能在这里顺手做掉：
 *    评论是「表达意见」，流转是「行使结论权」，两件事的权限完全不同（后者要指派人 or admin）。
 *    AI 侧同理：AI 判定入错库不代表评审进入「评审中」。
 * 2. **越权面收口**：作者 id 只由调用方（控制器取 `req.session.userId`）传入，
 *    本服务不接受任何请求体维度的身份字段；`addAi` 则把 `authorId` **强制为 NULL**，
 *    调用方无从指定——这也是 `ck_review_comments_source` 的数据库级要求。
 * 3. **前置校验**：`path`/`line` 必须同空或同非空（对应 `ck_review_comments_anchor`），
 *    `source='ai'` ⇔ `author_id IS NULL`（对应 `ck_review_comments_source`）。
 *    这里先拦一道给出**中文 400**，而不是让 PG 抛约束错误变成 500。
 */
@Injectable()
export class ReviewCommentsService {
  constructor(@Inject(DATA_SOURCE) private readonly ds: DataSource) {}

  /**
   * 某评审的全部评论，按 `id` 升序（= 写入顺序，也是前端「楼层」顺序）。
   * 先校验评审存在：`GET /reviews/不存在/comments` 要 404，而不是空数组。
   */
  async list(reviewId: number): Promise<ReviewCommentView[]> {
    await this.assertReviewExists(reviewId);
    const rows = await this.ds.query(
      `SELECT c.id, c.path, c.line, c.body, c.author_id, c.source, c.engine, c.created_at, u.username AS author_name
       FROM review_comments c
       LEFT JOIN users u ON u.id = c.author_id
       WHERE c.review_id = $1
       ORDER BY c.id ASC`,
      [reviewId],
    );
    return (rows as Record<string, unknown>[]).map((r) => this.toView(r));
  }

  /**
   * 写一条人工评论。**不触发状态流转**（见类头纪律 1）。
   * `authorId` 由控制器从 session 传入；本方法只校验**评审存在**与评论内容本身。
   */
  async addHuman(reviewId: number, authorId: number, input: ReviewCommentInput): Promise<ReviewCommentView> {
    const anchor = normalizeAnchor(input);
    const body = normalizeBody(input.body);
    await this.assertReviewExists(reviewId);
    const id = await this.insertComment({ reviewId, anchor, body, authorId, source: 'human', engine: null });
    return (await this.findById(id)) as ReviewCommentView;
  }

  /**
   * 作者本人修改自己的人工评论正文（review-detail-ux D1/D2/D3）。
   *
   * 只改 `body`：路径与行号是评论的**位置身份**，改位置属于「另写一条」，不是编辑；
   * 权限主体仅作者本人（管理员也无越权），且评审进入终态后冻结——评审结论一旦定稿，
   * 意见就是记录的一部分，不能在事后改写。
   */
  async updateHuman(reviewId: number, commentId: number, authorId: number, body: string): Promise<ReviewCommentView> {
    const text = normalizeBody(body);
    await this.assertEditableHuman(reviewId, commentId, authorId);
    await this.ds.query(`UPDATE review_comments SET body = $2 WHERE id = $1`, [commentId, text]);
    return (await this.findById(commentId)) as ReviewCommentView;
  }

  /** 作者本人删除自己的人工评论（硬删除）；权限与终态冻结规则同 `updateHuman`。 */
  async deleteHuman(reviewId: number, commentId: number, authorId: number): Promise<void> {
    await this.assertEditableHuman(reviewId, commentId, authorId);
    await this.ds.query(`DELETE FROM review_comments WHERE id = $1`, [commentId]);
  }

  /**
   * 编辑 / 删除的共同前置：评论属于该评审、作者是本人、评审未终态。
   *
   * 顺序是刻意定的：先保证评审存在（404），再看评论（404），再判作者（403），
   * 最后判终态（409）——这样「不是你的评论」不会因为评审已定稿而被报成「不能修改」，
   * 排查时看到的第一个原因就是真正的拦阻点。
   */
  private async assertEditableHuman(reviewId: number, commentId: number, authorId: number): Promise<void> {
    const review = await this.reviewRow(reviewId);
    const rows = (await this.ds.query(
      `SELECT id, review_id, author_id, source FROM review_comments WHERE id = $1`,
      [commentId],
    )) as Array<{ id: number; review_id: number; author_id: number | null; source: 'human' | 'ai' }>;
    const comment = rows[0];
    if (!comment || Number(comment.review_id) !== reviewId) {
      throw new HttpException('评论不存在', HttpStatus.NOT_FOUND);
    }
    if (comment.source !== 'human' || Number(comment.author_id) !== authorId) {
      throw new HttpException('只能编辑或删除自己的评论', HttpStatus.FORBIDDEN);
    }
    if (review.status === 'approved' || review.status === 'rejected') {
      throw new HttpException('评审已定稿，意见不可修改或删除', HttpStatus.CONFLICT);
    }
  }

  /**
   * AI 评论的**共用写入面**（T19 调用）：每条 finding 落一条评论。
   *
   * - `authorId` **强制 NULL**、`source='ai'`、`engine` 必填（调用方无从覆盖）；
   * - `path`/`line` 取 finding 的（可空，但必须**同空或同非空**），无锚点的整体判定合法；
   * - `body` 由 `severity` + `message` + 可选 `evidence` 拼成（前端只显示一个 body 字段）；
   * - **绝不触发 `transition()`**：AI 无状态变更权（`review.status` 与 `ai_state` 都不变）。
   *
   * 整批在一个事务里写：findings 是「一次初审的结论集」，半截落库会让评审页显示一份
   * 不完整的 AI 判定，比整批失败更难排查。
   */
  async addAi(reviewId: number, engine: string, findings: ReviewFindingInput[]): Promise<ReviewCommentView[]> {
    const name = engine?.trim();
    if (!name) throw new HttpException('engine 不能为空', HttpStatus.BAD_REQUEST);
    if (!Array.isArray(findings) || findings.length === 0) {
      throw new HttpException('findings 不能为空', HttpStatus.BAD_REQUEST);
    }
    // 先把整批校验干净再落库：避免前几条已写入、后面才因非法输入整批回滚（错误信息也更准）
    const prepared = findings.map((f) => ({
      anchor: normalizeAnchor(f),
      body: composeAiBody(f),
    }));
    await this.assertReviewExists(reviewId);

    const ids = await this.ds.transaction(async (mgr) => {
      const repo = mgr.getRepository(ReviewCommentEntity);
      const out: number[] = [];
      for (const p of prepared) {
        // 逐条 insert：INSERT 无「未命中」语义，不需要 affected 判定（裸 query 的 [rows,rowCount]
        // 二元组在写操作上判行数恒真，见 T12 的注释——这里用 repository 的返回值取 identity id）
        const saved = await repo.insert({
          reviewId, body: p.body, path: p.anchor.path, line: p.anchor.line,
          authorId: null, source: 'ai', engine: name,
        });
        out.push(saved.identifiers[0].id as number);
      }
      return out;
    });
    return (await this.findViews(ids)) as ReviewCommentView[];
  }

  /**
   * 评审详情：评审行 + 同一 revision 的提交元数据。
   *
   * `commits` 行缺失时**降级为 null**（review-detail-ux）：详情页仍要能打开，
   * 变更文件与影响面按空处理，提交信息块显示「暂无提交信息」——不能把「缓存没追上」
   * 变成整页 500。
   */
  async detail(reviewId: number): Promise<ReviewDetailView> {
    const review = await this.reviewRow(reviewId);
    const rows = (await this.ds.query(
      `SELECT changed_files, impact, author, commit_date, message
         FROM commits WHERE project_id = $1 AND revision = $2`,
      [review.project_id, review.revision],
    )) as Array<{
      changed_files: string[] | null;
      impact: CommitImpact | null;
      author: string;
      commit_date: string;
      message: string;
    }>;
    const commit = rows[0] ?? null;
    // OPT-06：commits.changed_files 是 svn log 的仓库根锚定路径，而评审页的 diff/评论/定位
    // 都是项目相对坐标系；这里按项目 svn_url 归一，手工评论表单的文件下拉才与 diff 对得上。
    const projectRows = (await this.ds.query(
      `SELECT svn_url FROM projects WHERE id = $1`,
      [review.project_id],
    )) as Array<{ svn_url: string | null }>;
    const svnUrl = projectRows[0]?.svn_url ?? '';
    // 逐人表态（多票共识）：按 created_at 升序（同刻按 id 稳定排序），整张表原样透出，聚合判定留给前端
    const verdictRows = (await this.ds.query(
      `SELECT v.user_id, v.verdict, v.created_at, u.username
       FROM review_verdicts v LEFT JOIN users u ON u.id = v.user_id
       WHERE v.review_id = $1 ORDER BY v.created_at, v.id`,
      [reviewId],
    )) as Array<{ user_id: number; verdict: 'approved' | 'rejected'; created_at: string; username: string | null }>;
    const assigneeIds = ((review.assignee_ids ?? []) as number[]);
    const assigneeRows = (
      assigneeIds.length
        ? ((await this.ds.query(`SELECT id, username FROM users WHERE id = ANY($1) ORDER BY id`, [assigneeIds])) as Array<{ id: number; username: string }>)
        : []
    );
    return {
      review: {
        id: review.id as number,
        projectId: review.project_id as number,
        revision: review.revision as number,
        status: review.status as string,
        assigneeIds: (review.assignee_ids ?? []) as number[],
        defaultReviewerIds: (review.default_reviewer_ids ?? null) as number[] | null,
        createdAt: new Date(review.created_at as string).toISOString(),
        decidedAt: review.decided_at ? new Date(review.decided_at as string).toISOString() : null,
        decidedBy: (review.decided_by ?? null) as number | null,
        aiState: review.ai_state as string,
        aiEngine: (review.ai_engine ?? null) as string | null,
        aiError: (review.ai_error ?? null) as string | null,
        aiBatch: (review.ai_batch ?? null) as AiBatchSummary | null,
      },
      changedFiles: ((commit?.changed_files ?? []) as string[]).map((p) => toProjectRelativePath(svnUrl, p)),
      // 未计算即 null（**不**套 /impact 那层 unavailable 合成，见 ReviewDetailView 注释）
      impact: commit?.impact ?? null,
      commit: commit
        ? { author: commit.author, date: new Date(commit.commit_date).toISOString(), message: commit.message }
        : null,
      verdicts: verdictRows.map((r) => ({
        userId: r.user_id,
        username: r.username ?? null,
        verdict: r.verdict,
        decidedAt: new Date(r.created_at).toISOString(),
      })),
      assignees: assigneeRows.map((r) => ({ id: r.id, username: r.username })),
    };
  }

  /** 单条评论的视图（含 authorName）：写入后回读，保证响应体是 DB 的真实形状 */
  private async findById(id: number): Promise<ReviewCommentView | undefined> {
    const rows = await this.findViews([id]);
    return rows[0];
  }

  /**
   * 批量回读视图，**保持传入 id 的顺序**（AI 写入要按 findings 原顺序返回）。
   * `WHERE id = ANY(...)` 的结果是无序的，所以先用 Map 索引再按入参顺序取——
   * 直接把 rows 映射回去会让「findings 顺序」在响应里随机重排。
   */
  private async findViews(ids: number[]): Promise<ReviewCommentView[]> {
    if (ids.length === 0) return [];
    const rows = (await this.ds.query(
      `SELECT c.id, c.path, c.line, c.body, c.author_id, c.source, c.engine, c.created_at, u.username AS author_name
       FROM review_comments c
       LEFT JOIN users u ON u.id = c.author_id
       WHERE c.id = ANY($1)`,
      [ids],
    )) as Record<string, unknown>[];
    const byId = new Map(rows.map((r) => [r.id as number, this.toView(r)]));
    return ids.map((id) => byId.get(id)).filter((v): v is ReviewCommentView => v !== undefined);
  }

  /** 评审行（裸行）或 404 */
  private async reviewRow(reviewId: number): Promise<Record<string, unknown>> {
    const rows = (await this.ds.query(
      `SELECT id, project_id, revision, status, assignee_ids, default_reviewer_ids, created_at,
              decided_at, decided_by, ai_state, ai_engine, ai_error, ai_batch
       FROM reviews WHERE id = $1`,
      [reviewId],
    )) as Record<string, unknown>[];
    if (!rows[0]) throw new HttpException('评审不存在', HttpStatus.NOT_FOUND);
    return rows[0];
  }

  private async assertReviewExists(reviewId: number): Promise<void> {
    await this.reviewRow(reviewId);
  }

  /**
   * 写入一条评论并返回新行 id。
   *
   * 用 `getRepository().insert()` 而不是裸 `query()`：裸 query 对 INSERT 也回 `[rows, rowCount]`，
   * `rows[0]` 是否可用取决于有无 `RETURNING`，很容易写成「拿着二元组当行用」而在运行时才炸。
   * repository 的 `.identifiers[0]` 是显式的 identity 契约。
   */
  private async insertComment(row: {
    reviewId: number; anchor: { path: string | null; line: number | null }; body: string;
    authorId: number | null; source: 'human' | 'ai'; engine: string | null;
  }): Promise<number> {
    const saved = await this.ds.getRepository(ReviewCommentEntity).insert({
      reviewId: row.reviewId,
      path: row.anchor.path,
      line: row.anchor.line,
      body: row.body,
      authorId: row.authorId,
      source: row.source,
      engine: row.engine,
    });
    return saved.identifiers[0].id as number;
  }

  private toView(r: Record<string, unknown>): ReviewCommentView {
    return {
      id: r.id as number,
      path: (r.path ?? null) as string | null,
      line: (r.line ?? null) as number | null,
      body: r.body as string,
      authorId: (r.author_id ?? null) as number | null,
      // author_id 为 NULL（AI）时 LEFT JOIN 自然给出 null；人类评论用户被删号也退化成 null
      authorName: (r.author_name ?? null) as string | null,
      source: r.source as 'human' | 'ai',
      engine: (r.engine ?? null) as string | null,
      createdAt: new Date(r.created_at as string).toISOString(),
    };
  }
}

/**
 * 锚点归一化：`path`/`line` 必须**同空或同非空**（`ck_review_comments_anchor`）。
 *
 * 应用层先拦一道的理由：不拦的话 PG 会抛 `ck_review_comments_anchor` 违反，
 * 用户拿到的是 500「服务器内部错误」而不是「你少给了一个字段」。DB 那条约束仍然保留——
 * 它是底线，防止将来有别的写入路径绕过这里。
 *
 * 只给 line 不给 path 同样非法（约束是双向的等式，不是单边蕴含）。
 */
function normalizeAnchor(input: { path?: string | null; line?: number | null }): { path: string | null; line: number | null } {
  const path = input.path?.trim() ? input.path.trim() : null;
  const line = input.line ?? null;
  if ((path === null) !== (line === null)) {
    throw new HttpException('path 与 line 必须同时给出或同时省略', HttpStatus.BAD_REQUEST);
  }
  if (line !== null && (!Number.isInteger(line) || line < 1)) {
    throw new HttpException('line 必须是正整数', HttpStatus.BAD_REQUEST);
  }
  return { path, line };
}

/** 评论正文：去空白后非空且不超过 4000 字符（DTO 的 @MaxLength 数的是 UTF-16 code unit，口径一致） */
function normalizeBody(body: unknown): string {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) throw new HttpException('body 不能为空', HttpStatus.BAD_REQUEST);
  if (text.length > MAX_BODY) throw new HttpException(`body 过长（上限 ${MAX_BODY} 字符）`, HttpStatus.BAD_REQUEST);
  return text;
}

/**
 * AI 判定的正文拼装：`[severity] message` + 可选的证据行。
 *
 * 合成一条 body 而不是给 `review_comments` 加 severity 列：前端只渲染一个文本块，
 * 而额外列会改变 T2 已定的表契约与 `ReviewCommentView` 形状；`evidence` 是给人看的
 * 佐证（代码片段/规则说明），附在正文里恰好保持「评论 = 一段话」的语义。
 */
function composeAiBody(f: ReviewFindingInput): string {
  if (!FINDING_SEVERITIES.includes(f.severity)) {
    throw new HttpException(`severity 必须是 ${FINDING_SEVERITIES.join('/')} 之一`, HttpStatus.BAD_REQUEST);
  }
  const message = typeof f.message === 'string' ? f.message.trim() : '';
  if (!message) throw new HttpException('finding 的 message 不能为空', HttpStatus.BAD_REQUEST);
  const head = `[${f.severity}] ${message}`;
  const evidence = f.evidence?.trim();
  return evidence ? `${head}\n\n证据：${evidence}` : head;
}
