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
import { CustomizationsController } from './customizations.controller';
import { FileUploadExceptionFilter } from './file-upload-exception.filter';
import { ProjectAccessGuard } from '../projects/access.guard';
import { ROLES_KEY } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';

const user: SessionUser = { id: 2, username: 'padmin', role: 'user' };

function makeCtrl() {
  const svc = { docUploadLedger: vi.fn(), docListLedger: vi.fn(), docDownloadLedger: vi.fn(), docDeleteLedger: vi.fn() };
  return { ctrl: new CustomizationsController(svc as never), svc };
}

// ---------- 路由挂点：静态 docs 段与既有 :cid 参数路由的形态锁定（本任务的接线本体） ----------
describe('docs 四端点路由元数据', () => {
  const P = CustomizationsController.prototype;

  it('路径 + HTTP 方法逐字', () => {
    expect(Reflect.getMetadata(PATH_METADATA, P.uploadDoc)).toBe(':id/customizations/:cid/docs');
    expect(Reflect.getMetadata(METHOD_METADATA, P.uploadDoc)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, P.listDocs)).toBe(':id/customizations/:cid/docs');
    expect(Reflect.getMetadata(METHOD_METADATA, P.listDocs)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, P.downloadDoc)).toBe(':id/customizations/:cid/docs/:docId/download');
    expect(Reflect.getMetadata(METHOD_METADATA, P.downloadDoc)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, P.removeDoc)).toBe(':id/customizations/:cid/docs/:docId');
    expect(Reflect.getMetadata(METHOD_METADATA, P.removeDoc)).toBe(RequestMethod.DELETE);
  });

  it('四端点 = 方法级 @Roles(admin,user) + ProjectAccessGuard；removeDoc 204', () => {
    for (const m of [P.uploadDoc, P.listDocs, P.downloadDoc, P.removeDoc]) {
      expect(Reflect.getMetadata(ROLES_KEY, m)).toEqual(['admin', 'user']);
      expect(Reflect.getMetadata(GUARDS_METADATA, m)).toContain(ProjectAccessGuard);
    }
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.removeDoc)).toBe(HttpStatus.NO_CONTENT);
  });

  it('uploadDoc 挂 FileInterceptor 与 FileUploadExceptionFilter（multer 错误中文化的唯一入口）', () => {
    expect(Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, P.uploadDoc)).toContain(FileUploadExceptionFilter);
    const interceptors = Reflect.getMetadata(INTERCEPTORS_METADATA, P.uploadDoc) as unknown[];
    expect(interceptors).toHaveLength(1); // FileInterceptor('file', options) 的动态类
    expect(typeof interceptors[0]).toBe('function');
  });
});

describe('uploadDoc', () => {
  it('缺 file 字段：400「必须提供 file 文件字段」，不触 service（拦截器放行但体缺文件段）', () => {
    const { ctrl, svc } = makeCtrl();
    // 直调下守卫 throw 是同步语义（Nest 路由管线里照常转异常响应）
    expect(() => ctrl.uploadDoc(3, 42, undefined as never, { user } as Request)).toThrow(BadRequestException);
    try {
      ctrl.uploadDoc(3, 42, undefined as never, { user } as Request);
      expect.unreachable('应同步抛出');
    } catch (e) {
      expect((e as BadRequestException).getStatus()).toBe(400);
      expect((e as BadRequestException).message).toBe('必须提供 file 文件字段');
    }
    expect(svc.docUploadLedger).not.toHaveBeenCalled();
  });

  it('透传 (id, cid, toStaged(file), actor)', async () => {
    const { ctrl, svc } = makeCtrl();
    const view = { id: 7, filename: 'a.pdf', sizeBytes: 9, contentType: 'application/pdf', uploadedByName: 'padmin', createdAt: '2026-10-27T00:00:00.000Z' };
    svc.docUploadLedger.mockResolvedValue(view);
    const out = await ctrl.uploadDoc(3, 42, {
      fieldname: 'file', originalname: 'a.pdf', encoding: '7bit', mimetype: 'application/pdf',
      size: 9, destination: '/d', filename: 'u1', path: '/d/u1',
    } as never, { user } as Request);
    expect(out).toBe(view);
    expect(svc.docUploadLedger).toHaveBeenCalledWith(3, 42, { path: '/d/u1', originalname: 'a.pdf', mimetype: 'application/pdf', size: 9 }, user);
  });
});

describe('listDocs / removeDoc（薄透传）', () => {
  it('listDocs → svc.docListLedger(id, cid)', async () => {
    const { ctrl, svc } = makeCtrl();
    svc.docListLedger.mockResolvedValue([]);
    const out = await ctrl.listDocs(3, 42);
    expect(out).toEqual([]);
    expect(svc.docListLedger).toHaveBeenCalledWith(3, 42);
  });
  it('removeDoc → svc.docDeleteLedger(id, cid, docId, actor)', async () => {
    const { ctrl, svc } = makeCtrl();
    svc.docDeleteLedger.mockResolvedValue(undefined);
    await ctrl.removeDoc(3, 42, 7, { user } as Request);
    expect(svc.docDeleteLedger).toHaveBeenCalledWith(3, 42, 7, user);
  });
});

describe('downloadDoc（design §4.1：手动三头 + StreamableFile）', () => {
  it('contentType null 兜底 octet-stream；Length 用 sizeBytes 字符串；Disposition RFC 5987；流原样进 StreamableFile', async () => {
    const { ctrl, svc } = makeCtrl();
    const stream = Readable.from([Buffer.from('%PDF-1.7')]);
    svc.docDownloadLedger.mockResolvedValue({ filename: '定制 报告 v1.pdf', contentType: null, sizeBytes: 1234, stream });
    const res = { set: vi.fn() };
    const out = await ctrl.downloadDoc(3, 42, 7, res as never);

    expect(svc.docDownloadLedger).toHaveBeenCalledWith(3, 42, 7);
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
    svc.docDownloadLedger.mockResolvedValue({ filename: 'b.xlsx', contentType: 'application/vnd.ms-excel', sizeBytes: 5, stream: Readable.from([]) });
    const res = { set: vi.fn() };
    await ctrl.downloadDoc(3, 42, 8, res as never);
    expect(res.set).toHaveBeenCalledWith(expect.objectContaining({ 'Content-Type': 'application/vnd.ms-excel' }));
  });
});
