export interface CommitItem {
  revision: number;
  author: string;
  date: string;
  message: string;
  changedCount: number;
  /** 该修订已有的评审 id（历史页「加入评审」的行内状态源）；null = 尚未加入评审 */
  reviewId: number | null;
}
export interface CommitsPage { total: number; page: number; pageSize: number; items: CommitItem[]; asOf: string | null; syncing: boolean }
export interface CommitFilter { author?: string; from?: string; to?: string; q?: string; path?: string; page: number; pageSize: number }
