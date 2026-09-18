import axios from 'axios';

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

// 影响面（T6 落库 commits.impact 的形状；与 packages/shared/src/impact.ts 同形——
// web 不直接 import @kb/shared 的类型到运行期代码，沿用本文件既有的 DTO 镜像做法）
export interface ImpactSymbol { name: string; path: string; line: number; kind: string; url: string }
export interface ImpactFile { path: string; level: 'symbol' | 'file'; symbols: ImpactSymbol[]; callers: ImpactSymbol[]; reason?: string }
export interface CommitImpact { level: 'symbol' | 'file' | 'unavailable'; computed_at: string; reason?: string; files: ImpactFile[] }

/** 影响面查询：GET /projects/:id/commits/:rev/impact（登录可读；直接回 jsonb，无外壳） */
export function fetchCommitImpact(projectId: number, rev: number): Promise<CommitImpact> {
  return api.get<CommitImpact>(`/projects/${projectId}/commits/${rev}/impact`).then((r) => r.data);
}
