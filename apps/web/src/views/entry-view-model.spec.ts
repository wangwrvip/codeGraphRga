import { describe, expect, it } from 'vitest';
import type { MyCustomizationView } from '../api';
import { canUseEntry, filterMyEntries, modelOptionLabel, parseBulkModels, roleLabel, ROLE_LABELS } from './entry-view-model';

describe('型号下拉 label（同名消歧）', () => {
  it('label = 型号（项目名）', () => {
    expect(modelOptionLabel({ model: 'f9164-v200', projectName: 'FGV100 视频监控' })).toBe('f9164-v200（FGV100 视频监控）');
  });
});

describe('角色可见性', () => {
  it('canUseEntry：仅 admin/customizer；roleLabel 三档+回退', () => {
    expect(canUseEntry('admin')).toBe(true);
    expect(canUseEntry('customizer')).toBe(true);
    expect(canUseEntry('user')).toBe(false);
    expect(canUseEntry('')).toBe(false);
    expect(ROLE_LABELS.customizer).toBe('定制录入员');
    expect(roleLabel('nobody')).toBe('用户');
  });
});

describe('我的条目筛选', () => {
  const mk = (over: Partial<MyCustomizationView>): MyCustomizationView =>
    ({ id: 1, customId: 'C-1', models: ['V8'], customDate: '2026-01-01', summary: null, category: null,
       customer: '客户甲', status: 'in_progress', releaseConfirmBy: null, releasePublishBy: null,
       releaseFirmware: null, releaseDate: null, docLinks: [], docFiles: 0, createdAt: '', updatedAt: '',
       revisions: [], projectId: 1, projectName: 'FGV100 视频监控', ...over });
  it('命中号/型号/客户名/摘要/项目名；空查询全回', () => {
    const items = [mk({}), mk({ customId: 'C-2', projectName: 'fg100 平台', customer: '客户乙' })];
    expect(filterMyEntries(items, ' c-1 ')).toHaveLength(1);
    expect(filterMyEntries(items, 'fg100')).toHaveLength(1);
    expect(filterMyEntries(items, '客户甲')).toHaveLength(1);
    expect(filterMyEntries(items, '')).toHaveLength(2);
  });
});

describe('批量粘贴解析（型号配置页）', () => {
  it('按换行/中英文逗号分号拆分、trim、去空、去重', () => {
    expect(parseBulkModels('f9164-v200\nNVR120，f9164-v200； ;x')).toEqual(['f9164-v200', 'NVR120', 'x']);
    expect(parseBulkModels('  \n \r\n ')).toEqual([]);
  });
});
