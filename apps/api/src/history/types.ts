/** 历史行反查到的定制条目摘要（customization-ledger 扩展：历史页「定制」列） */
export interface CommitCustomization {
  id: number;
  customId: string;
  models: string[];
  customDate: string;
}

export interface CommitItem {
  revision: number;
  author: string;
  date: string;
  message: string;
  changedCount: number;
  /** 该修订已有的评审 id（历史页「加入评审」的行内状态源）；null = 尚未加入评审 */
  reviewId: number | null;
  /** 该修订被哪些定制条目关联（一次批查；无则空数组） */
  customizations: CommitCustomization[];
}
export interface CommitsPage { total: number; page: number; pageSize: number; items: CommitItem[]; asOf: string | null; syncing: boolean }
export interface CommitFilter { author?: string; from?: string; to?: string; q?: string; path?: string; page: number; pageSize: number }
