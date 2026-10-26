import type { MyCustomizationView } from '../api';

/** 角色三档的中文名（侧栏身份标签与用户管理页共用；未知角色回退「用户」） */
export const ROLE_LABELS: Record<string, string> = { admin: '管理员', user: '用户', customizer: '定制录入员' };
export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? '用户';
}

/** 录入页准入：仅 admin / customizer（菜单可见与路由守卫同一判定，单一来源） */
export function canUseEntry(role: string): boolean {
  return role === 'admin' || role === 'customizer';
}

/** 下拉 option label：型号（项目名）——同名型号天然消歧（design §5） */
export function modelOptionLabel(o: { model: string; projectName: string }): string {
  return `${o.model}（${o.projectName}）`;
}

/** 我的条目筛选：命中号/型号/客户名/摘要/项目名（小写不敏感） */
export function filterMyEntries(items: MyCustomizationView[], q: string): MyCustomizationView[] {
  const key = q.trim().toLowerCase();
  if (!key) return items;
  return items.filter((e) =>
    [e.customId, e.models.join(' '), e.customer ?? '', e.summary ?? '', e.projectName]
      .join(' ')
      .toLowerCase()
      .includes(key));
}

/** 型号配置页批量粘贴解析：按换行/中英文逗号/分号拆分，trim、去空、去重（保序） */
export function parseBulkModels(text: string): string[] {
  return [...new Set(
    text
      .split(/[\n\r,，;；]+/)
      .map((v) => v.trim())
      .filter(Boolean),
  )];
}
