import { describe, expect, it } from 'vitest';
import type { CustomizationView } from '../api';
import { STATUS_LABELS, diffUrl, filterLedger, firstLine, isHttpLink, ledgerStats } from './ledger-view-model';

const mk = (over: Partial<CustomizationView> = {}): CustomizationView => ({
  id: 1,
  customId: 'FF625350002868BB',
  models: ['V200'],
  customDate: '2022-03-29',
  summary: null,
  category: null,
  customer: null,
  status: 'in_progress',
  releaseConfirmBy: null,
  releasePublishBy: null,
  releaseFirmware: null,
  releaseDate: null,
  docLinks: [],
  docFiles: 0,
  createdAt: '2026-10-23T00:00:00Z',
  updatedAt: '2026-10-23T00:00:00Z',
  revisions: [],
  ...over,
});

describe('ledgerStats', () => {
  it('四状态计数 + 无文档/无修订缺口', () => {
    const s = ledgerStats([
      mk(),
      mk({ status: 'released', docLinks: [{ ref: 'https://a', note: null }] }),
      mk({ status: 'closed', revisions: [{ id: 1, revision: 4050, commit: null }] }),
    ]);
    expect(s).toEqual({ total: 3, inProgress: 1, released: 1, closed: 1, noDocs: 2, noRevisions: 2 });
  });
});

describe('ledgerStats 双空口径（customization-docs）', () => {
  it('doc_links 与平台上传件均为空才计入「无文档关联」', () => {
    const s = ledgerStats([
      mk(),                                                                  // 双空 → 计入
      mk({ docFiles: 1 }),                                                   // 仅上传件 → 不计入
      mk({ docLinks: [{ ref: 'https://a', note: null }] }),                  // 仅外链 → 不计入
      mk({ docFiles: 3, docLinks: [{ ref: 'doc/定制/x.doc', note: null }] }), // 双有 → 不计入
    ]);
    expect(s.noDocs).toBe(1);
  });
});

describe('filterLedger', () => {
  const items = [
    mk(),
    mk({ customId: 'FF625350007686EB', models: ['F9164-V200'], customer: '河南电力', status: 'released' }),
  ];
  it('按定制号/型号成员/客户名子串命中（小写不敏感）；空查询全量', () => {
    expect(filterLedger(items, 'ff625350007686eb', 'all')).toHaveLength(1);
    expect(filterLedger(items, 'f9164', 'all')).toHaveLength(1);
    expect(filterLedger(items, '河南', 'all')).toHaveLength(1);
    expect(filterLedger(items, '', 'all')).toHaveLength(2);
    expect(filterLedger(items, '不存在', 'all')).toHaveLength(0);
  });
  it('状态过滤与搜索叠加', () => {
    expect(filterLedger(items, '', 'released')).toHaveLength(1);
    expect(filterLedger(items, 'FF625350002868BB', 'released')).toHaveLength(0);
  });
});

describe('diffUrl / firstLine / isHttpLink / STATUS_LABELS', () => {
  it('diffUrl 与项目详情页 openCommit 同口径', () => {
    expect(diffUrl('surveillance', 'fgv100', 4050)).toBe('/diff/surveillance/fgv100?rev=4050');
  });
  it('多行消息只取首行；http(s) 才是外链', () => {
    expect(firstLine('第一行\n第二行')).toBe('第一行');
    expect(isHttpLink('https://a.b/c')).toBe(true);
    expect(isHttpLink('http://a.b/c')).toBe(true);
    expect(isHttpLink('/trunk/文档/定制文档/FF1/需求.xlsx')).toBe(false);
    expect(STATUS_LABELS.released).toBe('已发布');
  });
});
