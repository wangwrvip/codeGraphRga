import type { CustomizationStatus } from '@kb/shared';
import type { CustomizationView } from '../api';

/** 定制类别固定选项（tweak：表单下拉单一来源；后端仍宽松校验，史前/CSV 值不受影响） */
export const CATEGORY_OPTIONS = ['简易定制', '小定制', '大定制'] as const;

/** 台账状态标签（web 侧展示字典；取值集与 @kb/shared 的 CUSTOMIZATION_STATUSES 同源） */
export const STATUS_LABELS: Record<CustomizationStatus, string> = {
  in_progress: '进行中',
  released: '已发布',
  closed: '已关闭',
};

export type StatusFilter = 'all' | CustomizationStatus;

export interface LedgerStats {
  total: number;
  inProgress: number;
  released: number;
  closed: number;
  noDocs: number;
  noRevisions: number;
}

/** 磁贴统计：四状态计数 + 两条关联线的缺口计数 */
export function ledgerStats(items: CustomizationView[]): LedgerStats {
  const stats: LedgerStats = { total: items.length, inProgress: 0, released: 0, closed: 0, noDocs: 0, noRevisions: 0 };
  for (const it of items) {
    if (it.status === 'in_progress') stats.inProgress += 1;
    else if (it.status === 'released') stats.released += 1;
    else stats.closed += 1;
    /** 磁贴「无文档关联」双空口径（spec：doc_links 与平台上传件**均为空**才计入） */
    if (it.docLinks.length === 0 && it.docFiles === 0) stats.noDocs += 1;
    if (it.revisions.length === 0) stats.noRevisions += 1;
  }
  return stats;
}

/** 搜索 + 状态过滤：命中定制号 / 任一型号 / 客户名 / 摘要子串（小写不敏感） */
export function filterLedger(items: CustomizationView[], q: string, status: StatusFilter): CustomizationView[] {
  const needle = q.trim().toLowerCase();
  return items.filter((it) => {
    if (status !== 'all' && it.status !== status) return false;
    if (!needle) return true;
    const hay = [it.customId, ...it.models, it.customer ?? '', it.summary ?? ''].join('\n').toLowerCase();
    return hay.includes(needle);
  });
}

/** 点修订跳整修订 diff（与项目详情页 openCommit 同口径，不带 path 过滤） */
export function diffUrl(productSlug: string, projectSlug: string, rev: number): string {
  return `/diff/${productSlug}/${projectSlug}?rev=${rev}`;
}

/** 提交信息首行（多行消息只展示第一行） */
export function firstLine(message: string): string {
  const idx = message.indexOf('\n');
  return (idx >= 0 ? message.slice(0, idx) : message).trim();
}

/** 文档关联是否渲染为可点外链：仅 http(s)（svn 路径是记录性 mono 文本，平台不读文档树） */
export function isHttpLink(ref: string): boolean {
  return /^https?:\/\//i.test(ref);
}
