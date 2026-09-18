import axios from 'axios';
import type { CommitImpact } from '@kb/shared';

export const api = axios.create({ baseURL: '/api', withCredentials: true, timeout: 30_000 });

api.interceptors.response.use(
  (r) => r,
  (err) => {
    if (err.response?.status === 401 && location.pathname !== '/login') location.href = '/login';
    return Promise.reject(err);
  },
);

export interface ProjectView { id: number; productSlug: string; slug: string; name: string; status: string; indexStatus: string; svnUrl: string; hasCredentials: boolean; usernameMasked: string | null; hasCert: boolean; lastSyncedRev: number | null; errorMsg: string | null; workdir: string }
export interface HitItem { name: string; kind: string; path: string; line: number; url: string }
export interface TreeResp { dirs: string[]; files: Array<{ name: string; size: number }> }
export interface FileResp { content: string; size: number; lineCount: number }
export interface CommitItem { revision: number; author: string; date: string; message: string; changedCount: number }
export interface CommitsPage { total: number; page: number; pageSize: number; items: CommitItem[]; asOf: string | null; syncing: boolean }
export interface DiffLineDto { t: '+' | '-' | ' '; s: string }
export interface DiffHunkDto { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLineDto[] }
export interface DiffFileDto { path: string; additions: number; deletions: number; hunks: DiffHunkDto[] }

// 影响面（T6 落库 commits.impact 的形状）——**直接复用 @kb/shared 的那一份类型**，不手工镜像：
// 镜像会独立漂移，且漂移是无声的（shared 变宽时 `const x: WebImpact = sharedValue` 仍编译通过），
// 而 api 侧 impact.service.ts 用的是真类型，同一份数据就会出现两份可独立漂移的定义。
// web 本就直接 import type 自 @kb/shared（ProjectDetailView.vue 等既有先例）。
export type { ImpactSymbol, ImpactFile, CommitImpact } from '@kb/shared';

/** 影响面查询：GET /projects/:id/commits/:rev/impact（登录可读；直接回 jsonb，无外壳） */
export function fetchCommitImpact(projectId: number, rev: number): Promise<CommitImpact> {
  return api.get<CommitImpact>(`/projects/${projectId}/commits/${rev}/impact`).then((r) => r.data);
}

// ---------------------------------------------------------------------------
// 评审（T14 详情/评论 + T15 列表）
// ---------------------------------------------------------------------------

/** 列表项：评审行 + 服务端 JOIN 出的项目名与提交人 */
export interface ReviewListItem {
  id: number; projectId: number; revision: number; status: string; assigneeIds: number[];
  aiState: string; createdAt: string; projectName: string; author: string; module: string | null;
}
export interface ReviewsPage { total: number; page: number; pageSize: number; items: ReviewListItem[] }

/** 评审详情（评审页一次拿全：评审行 + 变更文件 + 影响面）。
 *  `impact` 的类型来自 `@kb/shared`（`CommitImpact | null`）——**不得**退化成 `unknown`：
 *  那样「没算」（null）与「算了但算不出来」（level='unavailable'）在类型层就无法区分了。 */
export interface ReviewDetail {
  review: {
    id: number; projectId: number; revision: number; status: string; assigneeIds: number[];
    defaultReviewerIds: number[] | null; createdAt: string; decidedAt: string | null; decidedBy: number | null;
    aiState: string; aiEngine: string | null; aiError: string | null;
  };
  changedFiles: string[];
  impact: CommitImpact | null;
}

/** 评论（AI 与人工混排；AI 的 `authorId`/`authorName` 为 null、`engine` 有值） */
export interface ReviewComment {
  id: number; path: string | null; line: number | null; body: string;
  authorId: number | null; authorName: string | null;
  source: 'human' | 'ai'; engine: string | null; createdAt: string;
}

/** 评审列表：`mine=true` 由**服务端**按 session 用户过滤（前端不传用户 id） */
export function fetchReviews(p: {
  projectId?: number; status?: string; mine?: boolean; page: number; pageSize: number;
}): Promise<ReviewsPage> {
  return api.get<ReviewsPage>('/reviews', { params: p }).then((r) => r.data);
}

export function fetchReview(id: number): Promise<ReviewDetail> {
  return api.get<ReviewDetail>(`/reviews/${id}`).then((r) => r.data);
}

export function fetchReviewDiff(id: number): Promise<DiffFileDto[]> {
  return api.get<DiffFileDto[]>(`/reviews/${id}/diff`).then((r) => r.data);
}

export function fetchReviewComments(id: number): Promise<ReviewComment[]> {
  return api.get<ReviewComment[]>(`/reviews/${id}/comments`).then((r) => r.data);
}

/**
 * 写一条**人工**评论。锚点 `path`/`line` 必须同给或同省（服务端会给出中文 400）。
 *
 * **只发这三个字段**：`authorId`/`source`/`engine` 由服务端决定（服务端的
 * `ValidationPipe({whitelist:true})` 也会先剥掉未声明字段），传了既无效果也误导后来者。
 */
export function addReviewComment(id: number, body: { path?: string; line?: number; body: string }): Promise<ReviewComment> {
  return api.post<ReviewComment>(`/reviews/${id}/comments`, body).then((r) => r.data);
}

/**
 * 流转评审（通过 / 驳回 / 开始评审）。
 *
 * 权限是**服务端**强制的（非指派人且非 admin → 403）。前端按 `canOperateReview` 隐藏按钮
 * 只是体验层，**不是鉴权**，也不要在这里「兜底」判权限。
 */
export function transitionReview(id: number, to: 'reviewing' | 'approved' | 'rejected', comment?: string): Promise<void> {
  return api.post(`/reviews/${id}/transition`, { to, comment }).then(() => undefined);
}
