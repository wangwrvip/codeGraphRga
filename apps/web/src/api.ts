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
