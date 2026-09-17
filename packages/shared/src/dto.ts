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
