import 'reflect-metadata';
import { BadRequestException, HttpStatus, RequestMethod, StreamableFile } from '@nestjs/common';
import {
  EXCEPTION_FILTERS_METADATA,
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  INTERCEPTORS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import { CustomizationEntryController } from './customization-entry.controller';
import { FileUploadExceptionFilter } from '../customizations/file-upload-exception.filter';
import { ROLES_KEY } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';

const user: SessionUser = { id: 7, username: 'op', role: 'customizer' };

function makeCtrl() {
  const svc = { docUpload: vi.fn(), docList: vi.fn(), docDownload: vi.fn(), docDelete: vi.fn() };
  return { ctrl: new CustomizationEntryController(svc as never), svc };
}

// ---------- 路由挂点：entries/:cid/docs 四端点 + 声明顺序在 :cid 参数路由之前（本任务的接线本体） ----------
describe('docs 四端点路由元数据与声明顺序', () => {
  const P = CustomizationEntryController.prototype;

  it('路径 + HTTP 方法逐字', () => {
    expect(Reflect.getMetadata(PATH_METADATA, P.uploadDoc)).toBe('entries/:cid/docs');
    expect(Reflect.getMetadata(METHOD_METADATA, P.uploadDoc)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, P.listDocs)).toBe('entries/:cid/docs');
    expect(Reflect.getMetadata(METHOD_METADATA, P.listDocs)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, P.downloadDoc)).toBe('entries/:cid/docs/:docId/download');
    expect(Reflect.getMetadata(METHOD_METADATA, P.downloadDoc)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, P.removeDoc)).toBe('entries/:cid/docs/:docId');
    expect(Reflect.getMetadata(METHOD_METADATA, P.removeDoc)).toBe(RequestMethod.DELETE);
  });

  it('四端点声明在 mine 之后、PUT :cid（updateOwn）之前——声明序即 Nest 注册序', () => {
    // 原型自有属性按声明序枚举：放错位置 PUT :cid 会吞掉新路径段（路由顺序陷阱）
    const order = Object.getOwnPropertyNames(P);
    const at = (n: string) => order.indexOf(n);
    expect(at('mine')).toBeGreaterThan(-1);
    expect(at('updateOwn')).toBeGreaterThan(-1);
    for (const m of ['uploadDoc', 'listDocs', 'downloadDoc', 'removeDoc']) expect(at(m)).toBeGreaterThan(-1);
    expect(Math.min(at('uploadDoc'), at('listDocs'), at('downloadDoc'), at('removeDoc'))).toBeGreaterThan(at('mine'));
    expect(Math.max(at('uploadDoc'), at('listDocs'), at('downloadDoc'), at('removeDoc'))).toBeLessThan(at('updateOwn'));
  });

  it('边界口径：类级 @Controller(customizations) + @Roles(admin,customizer)，四端点无方法级 roles/守卫覆盖（继承类级）', () => {
    expect(Reflect.getMetadata(PATH_METADATA, CustomizationEntryController)).toBe('customizations');
    expect(Reflect.getMetadata(ROLES_KEY, CustomizationEntryController)).toEqual(['admin', 'customizer']);
    for (const m of [P.uploadDoc, P.listDocs, P.downloadDoc, P.removeDoc]) {
      expect(Reflect.getMetadata(ROLES_KEY, m)).toBeUndefined();
      expect(Reflect.getMetadata(GUARDS_METADATA, m)).toBeUndefined();
    }
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.removeDoc)).toBe(HttpStatus.NO_CONTENT);
  });

  it('uploadDoc 挂 FileInterceptor(docUploadInterceptorOptions) 与 FileUploadExceptionFilter（multer 错误中文化 + staging 回收链）', () => {
    expect(Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, P.uploadDoc)).toContain(FileUploadExceptionFilter);
    const interceptors = Reflect.getMetadata(INTERCEPTORS_METADATA, P.uploadDoc) as unknown[];
    expect(interceptors).toHaveLength(1); // FileInterceptor('file', docUploadInterceptorOptions) 的动态类
    expect(typeof interceptors[0]).toBe('function');
  });
});

describe('uploadDoc', () => {
  it('缺 file 字段：400「必须提供 file 文件字段」，不触 service', () => {
    const { ctrl, svc } = makeCtrl();
    expect(() => ctrl.uploadDoc(42, undefined as never, { user } as Request)).toThrow(BadRequestException);
    try {
      ctrl.uploadDoc(42, undefined as never, { user } as Request);
      expect.unreachable('应同步抛出');
    } catch (e) {
      expect((e as BadRequestException).getStatus()).toBe(400);
      expect((e as BadRequestException).message).toBe('必须提供 file 文件字段');
    }
    expect(svc.docUpload).not.toHaveBeenCalled();
  });

  it('透传 (cid, toStaged(file), actor)', async () => {
    const { ctrl, svc } = makeCtrl();
    const view = { id: 7, filename: 'a.pdf', sizeBytes: 9, contentType: 'application/pdf', uploadedByName: 'op', createdAt: '2026-10-27T00:00:00.000Z' };
    svc.docUpload.mockResolvedValue(view);
    const out = await ctrl.uploadDoc(42, {
      fieldname: 'file', originalname: 'a.pdf', encoding: '7bit', mimetype: 'application/pdf',
      size: 9, destination: '/d', filename: 'u1', path: '/d/u1',
    } as never, { user } as Request);
    expect(out).toBe(view);
    expect(svc.docUpload).toHaveBeenCalledWith(42, { path: '/d/u1', originalname: 'a.pdf', mimetype: 'application/pdf', size: 9 }, user);
  });
});

describe('listDocs / removeDoc（薄透传）', () => {
  it('listDocs → svc.docList(cid, actor)', async () => {
    const { ctrl, svc } = makeCtrl();
    svc.docList.mockResolvedValue([]);
    const out = await ctrl.listDocs(42, { user } as Request);
    expect(out).toEqual([]);
    expect(svc.docList).toHaveBeenCalledWith(42, user);
  });
  it('removeDoc → svc.docDelete(cid, actor, docId)', async () => {
    const { ctrl, svc } = makeCtrl();
    svc.docDelete.mockResolvedValue(undefined);
    await ctrl.removeDoc(42, 7, { user } as Request);
    expect(svc.docDelete).toHaveBeenCalledWith(42, user, 7);
  });
});

describe('downloadDoc（design §4.1：手动三头 + StreamableFile，与台账面同款）', () => {
  it('contentType null 兜底 octet-stream；Length 用 sizeBytes 字符串；Disposition RFC 5987；流原样进 StreamableFile', async () => {
    const { ctrl, svc } = makeCtrl();
    const stream = Readable.from([Buffer.from('%PDF-1.7')]);
    svc.docDownload.mockResolvedValue({ filename: '定制 报告 v1.pdf', contentType: null, sizeBytes: 1234, stream });
    const res = { set: vi.fn() };
    const out = await ctrl.downloadDoc(42, 7, { user } as Request, res as never);

    expect(svc.docDownload).toHaveBeenCalledWith(42, user, 7);
    expect(res.set).toHaveBeenCalledTimes(1);
    expect(res.set).toHaveBeenCalledWith({
      'Content-Type': 'application/octet-stream',
      'Content-Length': '1234',
      'Content-Disposition':
        "attachment; filename=\"download\"; filename*=UTF-8''%E5%AE%9A%E5%88%B6%20%E6%8A%A5%E5%91%8A%20v1.pdf",
    });
    expect(out).toBeInstanceOf(StreamableFile);
    expect(out.getStream()).toBe(stream);
  });

  it('有 contentType 时用库行原值', async () => {
    const { ctrl, svc } = makeCtrl();
    svc.docDownload.mockResolvedValue({ filename: 'b.xlsx', contentType: 'application/vnd.ms-excel', sizeBytes: 5, stream: Readable.from([]) });
    const res = { set: vi.fn() };
    await ctrl.downloadDoc(42, 8, { user } as Request, res as never);
    expect(res.set).toHaveBeenCalledWith(expect.objectContaining({ 'Content-Type': 'application/vnd.ms-excel' }));
  });
});
