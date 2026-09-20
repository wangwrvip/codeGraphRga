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

// ---------------------------------------------------------------------------
// 订阅设置与通知偏好（T10 的端点在服务端已就绪，这里只补前端调用）
// ---------------------------------------------------------------------------

/** 订阅的一条：含项目/产品展示字段（服务端 JOIN 出来的，前端不再二次取数） */
export interface SubscriptionItem {
  id: number; projectId: number; productSlug: string; projectSlug: string; projectName: string; pathPattern: string;
}

/**
 * 我的通知偏好。`address` 是**用户自己填的投递标识**（企微 userid / 钉钉手机号 / 邮箱），
 * 列表默认展示 `maskedAddress`——**本接口没有凭据字段**，渠道密钥（corpsecret / smtp pass）
 * 只存在于 `notification_channels`，由管理端的掩码视图负责，二者不得混同。
 */
export interface NotifyPref {
  kind: 'wecom' | 'dingtalk' | 'email'; address: string; maskedAddress: string;
}

export type ChannelKind = NotifyPref['kind'];

/** 通知渠道的中文名（三处 UI 共用一份，避免各写各的出现「企业微信/企微」两种叫法） */
export const CHANNEL_LABELS: Record<ChannelKind, string> = { wecom: '企业微信', dingtalk: '钉钉', email: '邮箱' };

export function fetchSubscriptions(): Promise<SubscriptionItem[]> {
  return api.get<SubscriptionItem[]>('/subscriptions').then((r) => r.data);
}

/** pathPattern 省略 = 订阅整个项目；非法 pattern 由**服务端**给 400 中文错误，前端不复刻校验规则 */
export function addSubscription(body: { projectId: number; pathPattern?: string }): Promise<{ id: number }> {
  return api.post<{ id: number }>('/subscriptions', body).then((r) => r.data);
}

export function deleteSubscription(id: number): Promise<void> {
  return api.delete(`/subscriptions/${id}`).then(() => undefined);
}

export function fetchNotifyPrefs(): Promise<NotifyPref[]> {
  return api.get<NotifyPref[]>('/me/notify-prefs').then((r) => r.data);
}

/** UPSERT（服务端按 `(user_id, kind)` 唯一约束换地址，不新增第二条）；回参只含掩码 */
export function putNotifyPref(kind: ChannelKind, address: string): Promise<{ kind: string; maskedAddress: string }> {
  return api.put<{ kind: string; maskedAddress: string }>(`/me/notify-prefs/${kind}`, { address }).then((r) => r.data);
}

/** 幂等：删不存在的渠道也 204（前端不必先查再删） */
export function deleteNotifyPref(kind: ChannelKind): Promise<void> {
  return api.delete(`/me/notify-prefs/${kind}`).then(() => undefined);
}

// ---------------------------------------------------------------------------
// 通知中心（T16）
// ---------------------------------------------------------------------------

/** 站内信一行。时间为 ISO 字符串；`readAt === null` 即未读；`link` 是**站内相对路径**（可空） */
export interface NotificationView {
  id: number; title: string; body: string; link: string | null;
  level: 'info' | 'alert'; readAt: string | null; createdAt: string; projectId: number | null;
}

/** 分页响应。`unread` 是**全量**未读数（与 `unreadOnly` 筛选无关）——导航角标与列表同源 */
export interface NotificationPage {
  total: number; page: number; pageSize: number; unread: number; items: NotificationView[];
}

/** 分页参数由**服务端**钳位（非法回落默认、超限钳到上限，不抛 400），前端不做重复校验 */
export function fetchNotifications(p: { page?: number; pageSize?: number; unreadOnly?: boolean }): Promise<NotificationPage> {
  return api.get<NotificationPage>('/notifications', { params: p }).then((r) => r.data);
}

/** 非本人（或不存在）→ 404（服务端不泄露存在性，前端只需当普通失败处理） */
export function markNotificationRead(id: number): Promise<void> {
  return api.post(`/notifications/${id}/read`).then(() => undefined);
}

/** 返回**真正被标记的行数**（= 调用前的未读数；已无未读时为 0），前端据此提示 */
export function markAllNotificationsRead(): Promise<{ updated: number }> {
  return api.post<{ updated: number }>('/notifications/read-all').then((r) => r.data);
}

// ---------------------------------------------------------------------------
// 个人访问令牌 PAT（T6；端点是 T5 的 /me/tokens 自服务三件套）
// ---------------------------------------------------------------------------

/** PAT 列表行（T5 GET /me/tokens 的六字段安全视图）：绝无 hash/明文；`revokedAt` 非空即已吊销 */
export interface TokenInfo { id: number; name: string; prefix: string; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }

/**
 * 明文 token **只在 POST 201 响应里回显这一次**（服务端只存 sha256，列表接口也只有 prefix）。
 * 前端拿到后只允许在一次性对话框里展示，不得写入任何持久状态（pinia/localStorage）。
 */
export function createToken(name: string): Promise<{ id: number; name: string; prefix: string; token: string; createdAt: string }> {
  return api.post<{ id: number; name: string; prefix: string; token: string; createdAt: string }>('/me/tokens', { name }).then((r) => r.data);
}

export function listTokens(): Promise<TokenInfo[]> {
  return api.get<TokenInfo[]>('/me/tokens').then((r) => r.data);
}

/** 非本人/不存在/已吊销一律 404（服务端不区分原因、不泄露存在性），前端当普通失败提示 */
export function revokeToken(id: number): Promise<void> {
  return api.delete(`/me/tokens/${id}`).then(() => undefined);
}
