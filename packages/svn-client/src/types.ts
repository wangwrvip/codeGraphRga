export interface SvnAuth { username?: string; password?: string; certPem?: string }

export interface SvnInfoResult { url: string; revision: number }

export interface SvnLogEntry {
  revision: number;
  author: string;
  date: string;
  message: string;
  changedFiles: string[];
}

export interface SvnLogOptions { fromRev?: number; limit?: number }
