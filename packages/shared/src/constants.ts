export const QUEUE_SVN_SYNC = 'svn-sync';
export const SVN_TIMEOUT_MS = 600_000;
export const SVN_RETRY_ATTEMPTS = 3;
export const SVN_BACKOFF_DELAY_MS = 5_000;
export const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
export const CERT_MAX_BYTES = 100 * 1024;
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const PROJECT_STATUS = ['creating', 'syncing', 'ready', 'error'] as const;
export type ProjectStatus = (typeof PROJECT_STATUS)[number];
export const INDEX_STATUS = ['pending', 'building', 'ready', 'error'] as const;
export type IndexStatus = (typeof INDEX_STATUS)[number];
export const SYNC_EVENT_KINDS = ['svn', 'index', 'cred'] as const;
export type SyncEventKind = (typeof SYNC_EVENT_KINDS)[number];
export const SYNC_EVENT_STATUS = ['ok', 'error', 'info'] as const;
export type SyncEventStatus = (typeof SYNC_EVENT_STATUS)[number];
export const USER_ROLES = ['admin', 'user'] as const;
export type UserRole = (typeof USER_ROLES)[number];
