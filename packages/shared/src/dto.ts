import type { IndexStatus, ProjectStatus, UserRole } from './constants';

export interface UserViewDto { id: number; username: string; role: UserRole }
export interface ProductViewDto { id: number; slug: string; name: string; status: 'active' | 'disabled' }
export interface ProjectViewDto {
  id: number;
  productSlug: string;
  slug: string;
  name: string;
  svnUrl: string;
  hasCredentials: boolean;
  usernameMasked: string | null;
  hasCert: boolean;
  status: ProjectStatus;
  indexStatus: IndexStatus;
  lastSyncedRev: number | null;
  errorMsg: string | null;
  workdir: string;
}
export interface SyncEventViewDto { id: number; kind: string; status: string; detail: unknown; createdAt: string }
export interface SyncJobDto { jobId: string }

export interface SvnSyncJobData { projectId: number; mode?: 'auto' | 'reindex' }
export function syncJobId(projectId: number): string {
  return `project:${projectId}:sync`;
}

// —— svn-commit-notify-review：监听 / 影响面 / 通知 / 评审 / AI 初审的队列载荷与幂等 jobId ——
// jobId 前缀由 shared 统一约定，api（生产端）与 worker（消费端）必须用同一份函数，避免字符串漂移。
// 注意 bullmq 对自定义 jobId 的限制：含 ':' 时冒号分段数必须**恰好为 3**（兼容老 repeatable 口径），
// 否则 `queue.add` 直接抛 `Custom Id cannot contain :`。故 2 段的函数禁止当 jobId 用（见各自注释）。
export interface WatchJobData { projectId: number }
/** 空载荷：唤醒扫描是全量 tick，不带参数 */
export interface WatchScanJobData { }
export interface ImpactJobData { projectId: number; revisions: number[]; batchId: string }
export interface NotifyJobData { projectId: number; revisions: number[]; batchId: string }
export interface ReviewJobData { projectId: number; revisions: number[]; batchId: string }
export interface AiReviewJobData { reviewId: number }
export interface ReviewTimeoutJobData { reviewId: number; escalate: boolean }

/** 禁止作 bullmq jobId（2 段带冒号 → 抛 `Custom Id cannot contain :`）；仅作 upsertJobScheduler 的 schedulerId */
export function watchJobId(projectId: number): string {
  return `watch:${projectId}`;
}
/** 禁止作 bullmq jobId（2 段带冒号 → 抛 `Custom Id cannot contain :`）：唤醒 job 因此不设自定义 id */
export function watchNowJobId(projectId: number): string {
  return `watch-now:${projectId}`;
}
export function watchScanJobId(): string {
  return 'watch-scan';
}
export function impactJobId(projectId: number, batchId: string): string {
  return `impact:${projectId}:${batchId}`;
}
export function notifyJobId(projectId: number, batchId: string): string {
  return `notify:${projectId}:${batchId}`;
}
export function reviewJobId(projectId: number, batchId: string): string {
  return `review:${projectId}:${batchId}`;
}
/** 禁止作 bullmq jobId（2 段带冒号 → 抛 `Custom Id cannot contain :`） */
export function aiReviewJobId(reviewId: number): string {
  return `ai-review:${reviewId}`;
}
/** 禁止作 bullmq jobId（2 段带冒号 → 抛 `Custom Id cannot contain :`） */
export function reviewTimeoutJobId(reviewId: number): string {
  return `review-timeout:${reviewId}`;
}
