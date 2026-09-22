export interface CommitItem { revision: number; author: string; date: string; message: string; changedCount: number }
export interface CommitsPage { total: number; page: number; pageSize: number; items: CommitItem[]; asOf: string | null; syncing: boolean }
export interface CommitFilter { author?: string; from?: string; to?: string; q?: string; path?: string; page: number; pageSize: number }
