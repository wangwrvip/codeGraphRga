import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DataSource } from 'typeorm';
import { CustomizationEntryService } from './customization-entry.service';
import type { CustomizationsService } from '../customizations/customizations.service';

const ACTOR = { id: 7, username: 'op', role: 'customizer' } as never;

function makeSvc(
  projectRows: Array<{ id: number; name: string; slug: string; models: string[]; product_slug: string; disabled_at?: Date | null }> = [],
  ownRows: Array<{ id: number; project_id: number; project_name: string }> = [],
) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const ds = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (/FROM projects p JOIN products pr/.test(sql)) return projectRows.filter((p) => !p.disabled_at && p.models.length > 0);
      if (/\$1 = ANY\(models\)/.test(sql)) return projectRows.filter((p) => p.models.includes(params[0]));
      if (/c\.id = \$1 AND c\.created_by = \$2/.test(sql)) return ownRows;
      if (/c\.created_by = \$1/.test(sql)) return [];
      if (/customization_revisions/.test(sql)) return [];
      return [];
    }),
  } as unknown as DataSource;
  const ledger = {
    createAs: vi.fn(async () => ({ id: 11, revisions: [], docLinks: [] })),
    update: vi.fn(async () => ({ id: 11, revisions: [], docLinks: [] })),
  } as unknown as CustomizationsService;
  return { svc: new CustomizationEntryService(ds, ledger), ledger, calls };
}

const PROJECTS = [
  { id: 1, name: 'FGV100 视频监控', slug: 'fgv100', models: ['f9164-v200', 'NVR120'], product_slug: 'surveillance' },
  { id: 2, name: 'fg100 平台', slug: 'fg100', models: ['f9164-v200'], product_slug: 'surveillance' },
  { id: 3, name: '已停用项目', slug: 'off', models: ['X1'], product_slug: 'surveillance', disabled_at: new Date() },
];

describe('GET models（下拉聚合）', () => {
  it('跨项目聚合、排停用、同名带项目名、按型号+项目名排序', async () => {
    const { svc } = makeSvc(PROJECTS);
    const out = await svc.listModels();
    expect(out).toEqual([
      { model: 'NVR120', projectId: 1, projectName: 'FGV100 视频监控' },
      { model: 'f9164-v200', projectId: 1, projectName: 'FGV100 视频监控' },
      { model: 'f9164-v200', projectId: 2, projectName: 'fg100 平台' },
    ]);
  });
});

describe('POST /customizations（型号→项目解析）', () => {
  const body = { customId: 'C-9', model: 'f9164-v200', customDate: '2026-10-26' };

  it('未登记 400', async () => {
    const { svc } = makeSvc(PROJECTS);
    await expect(svc.create({ ...body, model: 'Y-不存在' }, ACTOR)).rejects.toThrow(/型号未登记/);
  });
  it('多命中未带 projectId 400', async () => {
    const { svc } = makeSvc(PROJECTS);
    await expect(svc.create(body, ACTOR)).rejects.toThrow(/多个项目/);
  });
  it('多命中带 projectId → 委托 createAs（models=[model]、解析出的 projectId）并附项目名', async () => {
    const { svc, ledger } = makeSvc(PROJECTS);
    const out = await svc.create({ ...body, projectId: 1 }, ACTOR);
    expect(ledger.createAs).toHaveBeenCalledWith(1, { customId: 'C-9', customDate: '2026-10-26', models: ['f9164-v200'] }, ACTOR);
    expect(out).toMatchObject({ projectId: 1, projectName: 'FGV100 视频监控' });
  });
  it('带 projectId 但型号不属该项目 400', async () => {
    const { svc } = makeSvc(PROJECTS);
    await expect(svc.create({ ...body, projectId: 2, model: 'NVR120' }, ACTOR)).rejects.toThrow(/未登记在指定项目/);
  });
  it('命中停用项目 → 透传 createAs（由其 assertWritable 报 409）', async () => {
    const { svc, ledger } = makeSvc([{ ...PROJECTS[0], models: ['X1'], disabled_at: new Date() }]);
    await svc.create({ ...body, model: 'X1' }, ACTOR).catch(() => undefined);
    expect(ledger.createAs).toHaveBeenCalled();
  });
});

describe('mine / updateOwn', () => {
  it('mine 仅查 created_by=当前用户（SQL 参数断言）', async () => {
    const { svc, calls } = makeSvc(PROJECTS);
    await svc.mine(ACTOR);
    const q = calls.find((c) => /c\.created_by = \$1/.test(c.sql));
    expect(q?.params).toEqual([ACTOR ? 7 : 0]);
  });
  it('updateOwn：他人/NULL/不存在 → 404 同形「定制条目不存在」', async () => {
    const { svc } = makeSvc(PROJECTS, []);
    await expect(svc.updateOwn(99, {}, ACTOR)).rejects.toThrow(NotFoundException);
    await expect(svc.updateOwn(99, {}, ACTOR)).rejects.toThrow('定制条目不存在');
  });
  it('updateOwn：自己的条目 → 委托 ledger.update(..., "entry")', async () => {
    const { svc, ledger } = makeSvc(PROJECTS, [{ id: 11, project_id: 1, project_name: 'FGV100 视频监控' }]);
    await svc.updateOwn(11, { customId: 'C-9', model: 'f9164-v200', customDate: '2026-10-26', summary: 'x' }, ACTOR);
    expect(ledger.update).toHaveBeenCalledWith(1, 11, expect.objectContaining({ models: ['f9164-v200'] }), ACTOR, 'entry');
  });
});

describe('docs 薄委托（created_by 边界/停用 409/审计 via:"entry" 全在台账 service——同 create→createAs 先例）', () => {
  it('docUpload/docList/docDownload/docDelete 逐一透传 ledger.doc*Entry，零自身逻辑', async () => {
    const ledger = {
      docUploadEntry: vi.fn(async () => ({ id: 7, filename: 'a.pdf', sizeBytes: 9, contentType: 'application/pdf', uploadedByName: 'op', createdAt: '2026-10-27T00:00:00.000Z' })),
      docListEntry: vi.fn(async () => []),
      docDownloadEntry: vi.fn(async () => ({ filename: 'a.pdf', contentType: null, sizeBytes: 9, stream: null })),
      docDeleteEntry: vi.fn(async () => undefined),
    } as unknown as CustomizationsService;
    const svc = new CustomizationEntryService({} as never, ledger);
    const staged = { path: '/d/u1', originalname: 'a.pdf', mimetype: 'application/pdf', size: 9 };

    const up = await svc.docUpload(11, staged, ACTOR);
    const list = await svc.docList(11, ACTOR);
    const dl = await svc.docDownload(11, ACTOR, 7);
    await svc.docDelete(11, ACTOR, 7);

    expect(up).toMatchObject({ id: 7, filename: 'a.pdf' });
    expect(list).toEqual([]);
    expect(dl).toMatchObject({ filename: 'a.pdf' });
    expect(ledger.docUploadEntry).toHaveBeenCalledWith(11, staged, ACTOR);
    expect(ledger.docListEntry).toHaveBeenCalledWith(11, ACTOR);
    expect(ledger.docDownloadEntry).toHaveBeenCalledWith(11, ACTOR, 7);
    expect(ledger.docDeleteEntry).toHaveBeenCalledWith(11, ACTOR, 7);
  });
});
