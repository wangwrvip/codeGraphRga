import axios from 'axios';
import { isShareView, shareTokenForRequest } from './share-token';
import type { AiBatchSummary, BatchImportOutcome, CommitImpact, CustomizationDocView, CustomizationStatus, UserRole } from '@kb/shared';
import type { QaCitation, QaDegradedHit, QaSseEvent } from '@kb/shared';
// 唯一 SSE 拆包器（views/qa-view-model.ts）：askQuestion 的流式读取消费它，
// 禁止在 api 层再写第二份拆包实现（两份实现必然漂移）。
import { createSseParser } from './views/qa-view-model';

export const api = axios.create({ baseURL: '/api', withCredentials: true, timeout: 30_000 });

// 评审分享 token（review-share-token）：仅 `/reviews/<id>` 系请求携带，按 URL 里的评审 id 精确匹配。
// 其它接口（列表、项目、通知、auth/me 等）不带，服务端对它们也不认 token。
api.interceptors.request.use((config) => {
  const token = shareTokenForRequest(config.url);
  if (token) {
    config.headers = config.headers ?? {};
    (config.headers as Record<string, string>)['X-Review-Share-Token'] = token;
  }
  return config;
});

api.interceptors.response.use(
  (r) => r,
  (err) => {
    // 分享只读模式不跳登录：token 失效时由评审页显示「链接无效或已失效」。
    if (
      err.response?.status === 401 &&
      typeof location !== 'undefined' &&
      location.pathname !== '/login' &&
      !isShareView(location.pathname)
    ) {
      location.href = '/login';
    }
    return Promise.reject(err);
  },
);

export interface ProjectView { id: number; productSlug: string; slug: string; name: string; status: string; indexStatus: string; svnUrl: string; hasCredentials: boolean; usernameMasked: string | null; hasCert: boolean; hasClientCert: boolean; lastSyncedRev: number | null; errorMsg: string | null; workdir: string; disabledAt: string | null; models: string[] }
export interface HitItem { name: string; kind: string; path: string; line: number; url: string }
export interface CommitBrief { revision: number; author: string; date: string; message: string }
export interface TreeResp {
  dirs: string[];
  files: Array<{ name: string; size: number; lastCommit: CommitBrief | null }>;
  dirLastCommits: Record<string, CommitBrief>;
  asOf: string | null;
}
export interface FileResp { content: string; size: number; lineCount: number }
/** 历史行反查到的定制摘要（customization-ledger 扩展） */
export interface CommitCustomization { id: number; customId: string; models: string[]; customDate: string }
export interface CommitItem { revision: number; author: string; date: string; message: string; changedCount: number; reviewId: number | null; customizations: CommitCustomization[] }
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

/** 「加入评审」的响应两态：已加入（200，评审 id 直返）与已提交创建中（202，worker 异步建） */
export interface CommitReviewResp {
  reviewId?: number;
  existed?: boolean;
  queued?: boolean;
  reason?: string;
}

/** 历史页「加入评审」：把该 revision 手动挂进评审任务列表（走与自动评审同款的 worker 流程） */
export function requestCommitReview(projectId: number, rev: number): Promise<CommitReviewResp> {
  return api.post<CommitReviewResp>(`/projects/${projectId}/commits/${rev}/review`).then((r) => r.data);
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

/** 评审详情（评审页首屏一次拿全，省掉前端多次往返）。
 *  `impact` 的类型来自 `@kb/shared`（`CommitImpact | null`）——**不得**退化成 `unknown`：
 *  那样「没算」（null）与「算了但算不出来」（level='unavailable'）在类型层就无法区分了。 */
export interface ReviewCommitInfo { author: string; date: string; message: string }
export interface ReviewDetail {
  review: {
    id: number; projectId: number; revision: number; status: string; assigneeIds: number[];
    defaultReviewerIds: number[] | null; createdAt: string; decidedAt: string | null; decidedBy: number | null;
    aiState: string; aiEngine: string | null; aiError: string | null; aiBatch: AiBatchSummary | null;
  };
  changedFiles: string[];
  /** 本次提交的作者 / 时间 / 说明；`commits` 缺行时为 null（页面显示「暂无提交信息」） */
  commit: ReviewCommitInfo | null;
  impact: CommitImpact | null;
  /** 逐人表态行（api 侧按 created_at 升序；用户删号时 username 为 null） */
  verdicts: ReviewVerdictView[];
  /** 当前指派名单（api 侧按用户 id 升序） */
  assignees: ReviewAssigneeView[];
}

/** 逐人表态视图的一行（multi-reviewer-consensus，api 契约源 review-comments.service.ts）：
 *  一行 = 一个评审人的已落票结论（只有落了票的行，未表态者不在此列） */
export interface ReviewVerdictView {
  userId: number;
  username: string | null;
  verdict: 'approved' | 'rejected';
  decidedAt: string;
}

/** 指派名单视图的一行：JOIN users 补用户名 */
export interface ReviewAssigneeView { id: number; username: string }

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

/**
 * 变更文件清单（评审页可点击文件清单）：行是**纯元数据**，不含 hunks——r4161 量级是
 * 2059 文件，列表页把 hunks 拖回来就把按需加载废掉了。`stored=false` = 仅
 * commits.changed_files 提及（纯属性变更等，diff 无 Index 段）⇒ 点开必然 404，前端不发起请求。
 */
export interface ReviewFileItem {
  path: string; additions: number; deletions: number;
  isBinary: boolean; isTruncated: boolean; skipped: boolean; stored: boolean;
}

/** GET /reviews/:id/files 的响应：库存行数 + 浏览页链接要的两级 slug（工作副本现状）+ 并集清单 */
export interface ReviewFilesView {
  stored: number; productSlug: string; projectSlug: string; files: ReviewFileItem[];
}

/** 单文件 diff：DiffFileDto + 落库时的状态位（isTruncated 行 ±N 计数仍是全量，hunks 尾部被丢） */
export type ReviewFileDiffDto = DiffFileDto & { isBinary: boolean; isTruncated: boolean; skipped: boolean };

export function fetchReviewFiles(id: number): Promise<ReviewFilesView> {
  return api.get<ReviewFilesView>(`/reviews/${id}/files`).then((r) => r.data);
}

/** path 用列表接口给的 `files[].path` 原值（项目相对，UNIQUE(review_id,path) 可寻址） */
export function fetchReviewFileDiff(id: number, path: string): Promise<ReviewFileDiffDto> {
  return api.get<ReviewFileDiffDto>(`/reviews/${id}/file-diff`, { params: { path } }).then((r) => r.data);
}

// 旧端点 GET /reviews/:id/diff 服务端保留（兼容面，集成测试有回归护栏），web 侧已无调用方，
// 对应的 fetchReviewDiff 随评审页换装删除——留下的死函数正是本仓「交付物无调用方」要防的形态。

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
 * 编辑自己的人工评论正文（review-detail-ux）。只发 `body`：锚点是评论的位置身份，
 * 作者与 source 由服务端决定。服务端对「不是作者」「评审已定稿」「评论不存在」分别给出
 * 403 / 409 / 404，前端按 `response.data.message` 原样回显。
 */
export function updateReviewComment(id: number, commentId: number, body: string): Promise<ReviewComment> {
  return api.patch<ReviewComment>(`/reviews/${id}/comments/${commentId}`, { body }).then((r) => r.data);
}

/** 删除自己的人工评论（硬删除）；权限与终态冻结规则同 `updateReviewComment`。 */
export function deleteReviewComment(id: number, commentId: number): Promise<void> {
  return api.delete(`/reviews/${id}/comments/${commentId}`).then(() => undefined);
}

/**
 * 表态（通过 / 驳回；1.2 后 `'reviewing'` 已废止——「开始评审」不是流转，发它必 400）。
 *
 * 权限与状态机都是**服务端**强制的（非指派 → 403「仅被指派评审人可操作」；重复表态 →
 * 409「已表态过，不可重复表态」；非法流转 → 409「状态不允许该流转」）。前端按
 * `voteAvailability` 隐藏按钮只是体验层，**不是鉴权**，也不要在这里「兜底」判权限。
 */
export function transitionReview(id: number, to: 'approved' | 'rejected', comment?: string): Promise<void> {
  return api.post(`/reviews/${id}/transition`, { to, comment }).then(() => undefined);
}

// ---------------------------------------------------------------------------
// 评审转派（review-delegation）
// ---------------------------------------------------------------------------

/** 转派候选的一行（服务端 DelegationCandidateView 的 web 镜像：只有 id/username） */
export interface DelegationCandidate { id: number; username: string }

/**
 * 转派候选（GET /reviews/:id/delegation-candidates?q=）：可访问该项目、未停用、非 customizer、
 * 非自己、不在当前名单的用户。服务端只对当前评审人开放（非评审人 403），评审不可见 404、终态 409。
 */
export function fetchDelegationCandidates(id: number, q: string): Promise<DelegationCandidate[]> {
  return api.get<DelegationCandidate[]>(`/reviews/${id}/delegation-candidates`, { params: q ? { q } : {} }).then((r) => r.data);
}

/**
 * 转派（POST /reviews/:id/delegate）：把当前用户在名单里换成 userId。**只发 userId**：转派人
 * 由服务端从 session 取。非评审人 403 / 终态 409 / 已表态 409 / 目标非法 400 全在服务端，
 * 前端按 `response.data.message` 原样回显。成功回最新详情（名单已更新）。
 */
export function delegateReview(id: number, userId: number): Promise<ReviewDetail> {
  return api.post<ReviewDetail>(`/reviews/${id}/delegate`, { userId }).then((r) => r.data);
}

// ---------------------------------------------------------------------------
// AI 初审引擎（llm-rag / claude-headless 对比）
// ---------------------------------------------------------------------------

/** 平台认得的初审引擎（与服务端 `AI_ENGINES` 同一份词表；运行时选项在视图里硬编码展示文案） */
export type AiEngineName = 'llm-rag' | 'claude-headless';

/**
 * 用指定引擎重跑这笔评审的 AI 初审（admin；服务端重置 ai_state 后入队，202）。
 * worker 会**替换该引擎的旧意见**、保留另一引擎的意见——两份结论并存页面对比。
 */
export function rerunAiReview(id: number, engine: AiEngineName): Promise<{ queued: true; jobId: string }> {
  return api.post(`/reviews/${id}/ai-review`, { engine }).then((r) => r.data);
}

/** 项目级 AI 初审配置（PATCH /admin/projects/:id 的子集：开关 + 默认引擎） */
export function updateProjectAiConfig(
  projectId: number,
  body: { aiReviewEnabled?: boolean; aiEngine?: AiEngineName },
): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, body).then((r) => r.data);
}

/** project-disable：停用（true）/ 恢复（false）。停用原因可选，≤200 字符，**只进服务端审计 detail**。 */
export function setProjectDisabled(projectId: number, disabled: boolean, reason?: string): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, {
    disabled,
    ...(disabled && reason ? { disabledReason: reason } : {}),
  }).then((r) => r.data);
}

/**
 * 既有项目换凭据（PATCH /admin/projects/:id 的 credentials 合并语义；**仅 admin**，INFRA_FIELDS）。
 * 非空字段替换、留空保持库内现值（只换证书不掉用户名密码）；`credentials: null` 清除全部回匿名只读。
 * worker 每轮同步重新解密，改完下一轮即生效，无需重启。payload 组装见 project-credentials.ts。
 */
export function updateProjectCredentials(
  projectId: number,
  credentials: { username?: string; password?: string; caPem?: string; clientCertP12Base64?: string; clientCertPassword?: string } | null,
): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, { credentials }).then((r) => r.data);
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
  /** 可重发（评审报告邮件兜底）；载荷与 token 不在列表响应里 */
  canResend: boolean;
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

/**
 * 重发评审报告邮件（notification-resend-email）：admin 只能重发自己的通知行。
 * 202 = 已入队；投递结果由 worker 异步写回。
 */
export function resendNotification(id: number): Promise<void> {
  return api.post(`/notifications/${id}/resend`).then(() => undefined);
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

// ---------------------------------------------------------------------------
// 问答（T10；端点是 T9 的 /qa 会话四件套 + POST /projects/:id/qa SSE）
// ---------------------------------------------------------------------------

/** web 侧复用 @kb/shared 的 SSE 事件契约（同 CommitImpact 模式：不手工镜像，避免两份定义独立漂移） */
export type { QaSseEvent, QaCitation, QaDegradedHit } from '@kb/shared';

/** 会话列表/详情里的会话行（时间统一 ISO 字符串；title 由服务端按 QA_SESSION_TITLE_MAX 截断） */
export interface QaSessionInfo { id: number; projectId: number; title: string; createdAt: string; updatedAt: string }

/** 会话详情里的单条消息（citations 存 jsonb，无引用时为 null） */
export interface QaMessageInfo { id: number; role: 'user' | 'assistant'; content: string; citations: QaCitation[] | null; cached: boolean; degraded: boolean; createdAt: string }

/** 本人会话列表（projectId 过滤；服务端按 id 倒序） */
export function listQaSessions(projectId: number): Promise<QaSessionInfo[]> {
  return api.get<QaSessionInfo[]>('/qa/sessions', { params: { projectId } }).then((r) => r.data);
}

export function createQaSession(projectId: number): Promise<{ id: number }> {
  return api.post<{ id: number }>('/qa/sessions', { projectId }).then((r) => r.data);
}

/** 会话 + 全量消息（id 升序）；非本人/不存在 → 404 */
export function fetchQaSession(id: number): Promise<{ session: QaSessionInfo; messages: QaMessageInfo[] }> {
  return api.get<{ session: QaSessionInfo; messages: QaMessageInfo[] }>(`/qa/sessions/${id}`).then((r) => r.data);
}

/** 幂等语义同服务端：删他人会话也是 404，前端当普通失败提示 */
export function deleteQaSession(id: number): Promise<void> {
  return api.delete(`/qa/sessions/${id}`).then(() => undefined);
}

/** 服务端错误体的 message 提取守卫（Nest 校验失败时 message 可能是数组，这里只认字符串） */
function isMessageBody(data: unknown): data is { message: string } {
  return typeof data === 'object' && data !== null && typeof (data as { message?: unknown }).message === 'string';
}

/**
 * SSE 问答：原生 fetch（axios 不支持流式读取）——POST + getReader 逐块读 text/event-stream。
 *
 * **时序红线（T9 契约）**：429（并发超限）/404（会话不存在）发生在事件流开始**之前**，
 * 以普通 JSON 错误返回——必须先核对 `res.ok` 与 Content-Type 再进入流式读取，
 * 否则会把错误体当流啃完、静默产出零事件。每个事件经唯一拆包器解析后交给 `onEvent`；
 * 流中途的失败由服务端以 error 事件下发（不抛异常），只有流前错误才走 reject。
 */
export async function askQuestion(
  projectId: number,
  body: { sessionId: number; question: string },
  onEvent: (e: QaSseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/projects/${projectId}/qa`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok || !contentType.includes('text/event-stream')) {
    let message = `问答请求失败（HTTP ${res.status}）`;
    try {
      const data: unknown = await res.json();
      if (isMessageBody(data)) message = data.message;
    } catch {
      // 非 JSON 错误体：保留默认提示（含状态码，可定位是哪一层拒绝）
    }
    throw new Error(message);
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error('当前浏览器不支持流式读取');
  const parser = createSseParser();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const e of parser.push(decoder.decode(value, { stream: true }))) onEvent(e);
  }
  // 冲出解码器里残余的多字节字符（stream:true 会把半个 UTF-8 序列留到下一次）
  for (const e of parser.push(decoder.decode())) onEvent(e);
}

// ---------------------------------------------------------------------------
// 用户管理（admin-user-management）
// ---------------------------------------------------------------------------

/** 管理端用户列表项：GET /admin/users 返回形状（服务端 UserAdminItem 的 web 镜像，字段同源） */
export interface UserAdminItem {
  id: number; username: string; role: UserRole;
  /** 投递邮箱（user_notify_prefs kind='email'）；未配置 → null */
  email: string | null;
  /** 停用位：true = 登录与既有会话都被 401 */
  disabled: boolean;
}

/** 用户检索（渐进搜索）：q 为空 → 前 50 个 */
export function searchUsers(q: string): Promise<UserAdminItem[]> {
  return api.get<UserAdminItem[]>('/admin/users', { params: q ? { q } : {} }).then((r) => r.data);
}

/** 创建账号：校验在服务端（400 中文错误直出），前端仅做即时反馈 */
export function createUser(body: { username: string; password: string; email: string; role?: 'admin' | 'user' }): Promise<UserAdminItem> {
  return api.post<UserAdminItem>('/admin/users', body).then((r) => r.data);
}

/** 部分更新：只送要改的字段（password/email/disabled）；username/role 服务端不接受 */
export function updateUser(id: number, body: { password?: string; email?: string; disabled?: boolean }): Promise<UserAdminItem> {
  return api.patch<UserAdminItem>(`/admin/users/${id}`, body).then((r) => r.data);
}

// ---------------------------------------------------------------------------
// 项目访问白名单（group-project-access；端点是 /admin/projects/:id/access 读写两件套）
// ---------------------------------------------------------------------------

/** 名单一行：userId/username/加入时间——服务端 JOIN users 回显，无任何敏感字段 */
export interface ProjectAccessItem {
  userId: number;
  username: string;
  addedAt: string;
}

/** 当前名单（admin；ORDER BY userId）。项目不存在 → 404 */
export function getProjectAccess(id: number): Promise<{ users: ProjectAccessItem[] }> {
  return api.get<{ users: ProjectAccessItem[] }>(`/admin/projects/${id}/access`).then((r) => r.data);
}

/** 全量替换：userIds 即该项目替换后的完整名单（空数组 = 清空 → 收紧为仅 admin）。
 *  校验/级联（移除用户连带删其订阅）都在服务端事务内，前端只提交完整数组。 */
export function putProjectAccess(id: number, userIds: number[]): Promise<{ users: ProjectAccessItem[] }> {
  return api.put<{ users: ProjectAccessItem[] }>(`/admin/projects/${id}/access`, { userIds }).then((r) => r.data);
}

/** 受限选人条目：GET /admin/projects/:id/access/users 返回形状（服务端 UserPickerItem 的 web 镜像） */
export interface AccessUserOption {
  id: number;
  username: string;
}

/** 受限选人（project-admin-delegation）：名单卡选人走这里（字段收敛：只回 id/username，
 *  项目管理员可用）；既有 searchUsers（GET /admin/users）保留给其它 admin 选人消费方。 */
export function searchAccessUsers(projectId: number, q: string): Promise<AccessUserOption[]> {
  return api.get<AccessUserOption[]>(`/admin/projects/${projectId}/access/users`, { params: q ? { q } : {} }).then((r) => r.data);
}

// ---------------------------------------------------------------------------
// 评审人设置（multi-reviewer-consensus，task 4.2）：默认评审人名单 + 可选路由规则
// ---------------------------------------------------------------------------

/** 路由规则一行：pattern 命中 app/**（项目相对）即按 reviewerIds 全员指派；priority 越小越优先 */
export interface ReviewRouteItem { pattern: string; reviewerIds: number[]; priority: number }

export function getReviewRoutes(projectId: number): Promise<ReviewRouteItem[]> {
  return api.get<ReviewRouteItem[]>(`/admin/projects/${projectId}/review-routes`).then((r) => r.data);
}

/** 整体替换（与后端 PUT 语义一致：提交的规则列表即全部规则） */
export function putReviewRoutes(projectId: number, routes: ReviewRouteItem[]): Promise<ReviewRouteItem[]> {
  return api.put<ReviewRouteItem[]>(`/admin/projects/${projectId}/review-routes`, { routes }).then((r) => r.data);
}

export function updateProjectDefaultReviewers(projectId: number, defaultReviewerIds: number[]): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, { defaultReviewerIds }).then((r) => r.data);
}

/** 自动评审触发与时限（review-config-ui）：时限传 null = 清除项目级覆盖、回落全局默认 */
export function updateProjectReviewConfig(
  projectId: number,
  body: { autoReview?: boolean; reviewTimeoutHours?: number | null; reviewEscalateHours?: number | null },
): Promise<unknown> {
  return api.patch(`/admin/projects/${projectId}`, body).then((r) => r.data);
}

// ---------------------------------------------------------------------------
// 定制台账（平台侧可写）：条目 CRUD + CSV 行导入 + 修订关联。
// 权限同评审人设置口径（admin + 名单内项目管理员）；代码关联点按跳 /diff?rev=N。
// ---------------------------------------------------------------------------

/** 与服务端 CustomizationsService 的视图同形；status 三值来自 @kb/shared（不手工镜像） */
export interface CustomizationRevisionView {
  id: number;
  revision: number;
  /** null = 该修订尚未同步进知识库（灰标不可点） */
  commit: { author: string; date: string; message: string } | null;
}
export interface CustomizationView {
  id: number;
  customId: string;
  models: string[];
  customDate: string;
  summary: string | null;
  category: string | null;
  customer: string | null;
  status: CustomizationStatus;
  releaseConfirmBy: string | null;
  releasePublishBy: string | null;
  releaseFirmware: string | null;
  releaseDate: string | null;
  /** 平台上传件数（服务端 SELECT_ENTRY 的 docs_count；磁贴「无文档关联」判据——doc_links 形态已移除） */
  docFiles: number;
  createdAt: string;
  updatedAt: string;
  revisions: CustomizationRevisionView[];
}

/** 新建/编辑提交体：三元组三项必填，其余可空后补 */
export interface CustomizationPayload {
  customId: string;
  models: string[];
  customDate: string;
  summary?: string | null;
  category?: string | null;
  customer?: string | null;
  status?: string;
  releaseConfirmBy?: string | null;
  releasePublishBy?: string | null;
  releaseFirmware?: string | null;
  releaseDate?: string | null;
}

/** CSV 导入行：字段为**原样字符串**（空串=未填），归一与校验收口在服务端（逐行结果报告） */
export interface CustomizationImportRow {
  line: number;
  customId: string;
  models: string[];
  customDate: string;
  category: string;
  customer: string;
  summary: string;
  status: string;
  releaseConfirmBy: string;
  releasePublishBy: string;
  releaseFirmware: string;
  releaseDate: string;
  revisions: string[];
}

export interface CustomizationImportOutcome {
  total: number;
  /** 新建条目的展示键「号｜型号/型号｜日期」 */
  inserted: string[];
  skipped: Array<{ entry: string; reason: 'exists' | 'duplicate-in-file' }>;
  failed: Array<{ line: number; customId: string | null; reason: string }>;
  warnings: Array<{ entry: string; reason: string }>;
}

export function fetchCustomizations(projectId: number): Promise<CustomizationView[]> {
  return api.get<CustomizationView[]>(`/admin/projects/${projectId}/customizations`).then((r) => r.data);
}

export function createCustomization(projectId: number, body: CustomizationPayload): Promise<CustomizationView> {
  return api.post<CustomizationView>(`/admin/projects/${projectId}/customizations`, body).then((r) => r.data);
}

export function updateCustomization(projectId: number, cid: number, body: CustomizationPayload): Promise<CustomizationView> {
  return api.put<CustomizationView>(`/admin/projects/${projectId}/customizations/${cid}`, body).then((r) => r.data);
}

export function deleteCustomization(projectId: number, cid: number): Promise<void> {
  return api.delete(`/admin/projects/${projectId}/customizations/${cid}`).then(() => undefined);
}

export function importCustomizations(projectId: number, rows: CustomizationImportRow[]): Promise<CustomizationImportOutcome> {
  return api.post<CustomizationImportOutcome>(`/admin/projects/${projectId}/customizations/import`, { rows }).then((r) => r.data);
}

/** GET /customizations/doc-accept：运行时上传后缀白名单（KB_DOC_EXT_WHITELIST 可配）。
 *  未配置时服务端回内置默认——与 api 校验同源，前端 accept/预检用它，替代编译期常量。 */
export function fetchDocAccept(): Promise<{ exts: string[]; accept: string }> {
  return api.get<{ exts: string[]; accept: string }>('/customizations/doc-accept').then((r) => r.data);
}

/**
 * 文件夹批量导入：把用户所选文件夹内的全部文件（含相对路径）一次性提交。
 * `webkitRelativePath` 是浏览器为文件夹选择器填的「文件夹名/子目录/文件」路径——后端靠它
 * 还原 定制号/型号/日期 层级；无该属性时退回文件名（等价于放在根目录，会因层级不足失败）。
 *
 * `onUploadProgress` 用于分批提交时展示单批上传百分比（回调参数为 axios 的进度事件，
 * `loaded`/`total` 可能为 undefined——浏览器未给出总大小时前端自行兜底）。
 */
export function importCustomizationFolder(
  projectId: number,
  files: File[],
  onUploadProgress?: (loaded: number, total: number) => void,
): Promise<BatchImportOutcome> {
  const fd = new FormData();
  for (const f of files) fd.append('files', f, (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name);
  // 最多 500 个小文件 + 500 行 CSV：放宽实例默认 30s（与单文件上传同款考量）
  return api.post<BatchImportOutcome>(`/admin/projects/${projectId}/customizations/docs/import-folder`, fd, {
    timeout: 300_000,
    ...(onUploadProgress
      ? { onUploadProgress: (e) => onUploadProgress(e.loaded ?? 0, e.total ?? 0) }
      : {}),
  }).then((r) => r.data);
}

export function addCustomizationRevision(projectId: number, cid: number, revision: number): Promise<CustomizationView> {
  return api.post<CustomizationView>(`/admin/projects/${projectId}/customizations/${cid}/revisions`, { revision }).then((r) => r.data);
}

export function removeCustomizationRevision(projectId: number, cid: number, revision: number): Promise<CustomizationView> {
  return api.delete<CustomizationView>(`/admin/projects/${projectId}/customizations/${cid}/revisions/${revision}`).then((r) => r.data);
}

// ---------------------------------------------------------------------------
// 定制录入员面（customization-entry）：顶层 /customizations 端点族，@Roles('admin','customizer')。
// 型号→项目解析在服务端；录入员认知里只有设备型号（带项目名消歧）。
// ---------------------------------------------------------------------------
export interface EntryModelOption { model: string; projectId: number; projectName: string }

/** 我的条目：台账视图 + 所属项目（项目名是系统解析出的展示项） */
export interface MyCustomizationView extends CustomizationView { projectId: number; projectName: string }

export interface EntryCustomizationPayload {
  customId: string;
  model: string;
  customDate: string;
  /** 同名型号登记在多个项目时必填（消歧） */
  projectId?: number;
  summary?: string | null;
  category?: string | null;
  customer?: string | null;
  status?: string;
  releaseConfirmBy?: string | null;
  releasePublishBy?: string | null;
  releaseFirmware?: string | null;
  releaseDate?: string | null;
}

export function fetchEntryModels(): Promise<EntryModelOption[]> {
  return api.get<EntryModelOption[]>('/customizations/models').then((r) => r.data);
}

export function createEntryCustomization(body: EntryCustomizationPayload): Promise<MyCustomizationView> {
  return api.post<MyCustomizationView>('/customizations', body).then((r) => r.data);
}

export function fetchMyCustomizations(): Promise<MyCustomizationView[]> {
  return api.get<MyCustomizationView[]>('/customizations/mine').then((r) => r.data);
}

export function updateEntryCustomization(cid: number, body: EntryCustomizationPayload): Promise<MyCustomizationView> {
  return api.put<MyCustomizationView>(`/customizations/${cid}`, body).then((r) => r.data);
}

// ---------------------------------------------------------------------------
// 定制文档平台上传件（customization-docs）：台账面与录入员面共用 DocFace 形参。
// ---------------------------------------------------------------------------

/** 上传件视图类型随端点族一并出（ImpactSymbol/QaSseEvent 同款 re-export；组件层从本模块取，不直碰 @kb/shared） */
export type { BatchImportFileOutcome, BatchImportOutcome, CustomizationDocView } from '@kb/shared';

/** 上传件的两张面：台账面（项目内，admin/可访问用户）与录入员面（跨项目、仅自己条目） */
export type DocFace = { kind: 'ledger'; projectId: number; cid: number } | { kind: 'entry'; cid: number };

/** 两面路径前缀（与 api 端点族一一对应） */
function docsBase(face: DocFace): string {
  return face.kind === 'ledger'
    ? `/admin/projects/${face.projectId}/customizations/${face.cid}/docs`
    : `/customizations/entries/${face.cid}/docs`;
}

export async function uploadCustomizationDoc(face: DocFace, file: File): Promise<CustomizationDocView> {
  const fd = new FormData();
  fd.append('file', file); // 字段名与 FileInterceptor('file') 对齐；勿手设 Content-Type（浏览器自动带 multipart boundary）
  const r = await api.post<CustomizationDocView>(docsBase(face), fd, { timeout: 120_000 }); // 50MB 内网上传，放宽实例默认 30s
  return r.data;
}

export function fetchCustomizationDocs(face: DocFace): Promise<CustomizationDocView[]> {
  return api.get<CustomizationDocView[]>(docsBase(face)).then((r) => r.data);
}

/** blob 下载：中文文件名由 saveBlob 兜住；错误体也是 Blob，组件层解析中文 message */
export function fetchCustomizationDocBlob(face: DocFace, docId: number): Promise<Blob> {
  return api.get<Blob>(`${docsBase(face)}/${docId}/download`, { responseType: 'blob' }).then((r) => r.data);
}

export function deleteCustomizationDoc(face: DocFace, docId: number): Promise<void> {
  return api.delete(`${docsBase(face)}/${docId}`).then(() => undefined);
}

/** 型号配置页：登记/清空项目设备型号（PATCH /admin/projects/:id 的 models 字段，admin-only INFRA_FIELDS） */
export function updateProjectModels(projectId: number, models: string[]): Promise<ProjectView> {
  return api.patch<ProjectView>(`/admin/projects/${projectId}`, { models }).then((r) => r.data);
}

/** 型号配置页数据源：admin 项目全量列表（GET /admin/projects） */
export function fetchAdminProjects(): Promise<ProjectView[]> {
  return api.get<ProjectView[]>('/admin/projects').then((r) => r.data);
}
