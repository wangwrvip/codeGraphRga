import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Req, Res, StreamableFile, UploadedFile, UseFilters, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Request, Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import type { MulterFile } from 'multer';
import type { CustomizationDocView } from '@kb/shared';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { ProjectAccessGuard } from '../projects/access.guard';
import { CustomizationsService, type ImportOutcome, type CustomizationView, type DocDownload } from './customizations.service';
import { AddRevisionDto, CreateCustomizationDto, ImportCustomizationsDto, UpdateCustomizationDto } from './dto';
import { docUploadInterceptorOptions, toStaged } from './doc-upload-http';
import { FileUploadExceptionFilter } from './file-upload-exception.filter';
import { contentDispositionValue } from './doc-storage.service';

/**
 * 定制台账（平台侧可写）。挂 `admin/projects`，类级 `@Roles('admin')` 兜底；
 * 全部方法对名单内项目管理员开放（方法级 `@Roles('admin','user')` + `ProjectAccessGuard`，
 * 名单外 404 同形「项目不存在」，未登录 401 由全局 SessionsGuard 兜）——同 review-routes 口径。
 * 读（GET）不闸停用；其余写方法在 service 内 assertWritable（409「项目已停用…」）。
 * `import` 路由声明在 `:cid` 路由之前（静态段优先的显式保险）。
 */
@Controller('admin/projects')
@Roles('admin')
export class CustomizationsController {
  constructor(private readonly svc: CustomizationsService) {}

  @Get(':id/customizations')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  list(@Param('id', ParseIntPipe) id: number): Promise<CustomizationView[]> {
    return this.svc.list(id);
  }

  @Post(':id/customizations')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  create(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateCustomizationDto, @Req() req: Request): Promise<CustomizationView> {
    return this.svc.create(id, dto, req.user as SessionUser);
  }

  /** CSV 行导入（只新增跳过，逐行结果报告） */
  @Post(':id/customizations/import')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  importRows(@Param('id', ParseIntPipe) id: number, @Body() dto: ImportCustomizationsDto, @Req() req: Request): Promise<ImportOutcome> {
    return this.svc.importRows(id, dto.rows, req.user as SessionUser);
  }

  @Put(':id/customizations/:cid')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Body() dto: UpdateCustomizationDto,
    @Req() req: Request,
  ): Promise<CustomizationView> {
    return this.svc.update(id, cid, dto, req.user as SessionUser);
  }

  @Delete(':id/customizations/:cid')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id', ParseIntPipe) id: number, @Param('cid', ParseIntPipe) cid: number, @Req() req: Request): Promise<void> {
    return this.svc.remove(id, cid, req.user as SessionUser);
  }

  @Post(':id/customizations/:cid/revisions')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  addRevision(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Body() dto: AddRevisionDto,
    @Req() req: Request,
  ): Promise<CustomizationView> {
    return this.svc.addRevision(id, cid, dto.revision, req.user as SessionUser);
  }

  @Delete(':id/customizations/:cid/revisions/:rev')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  removeRevision(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Param('rev', ParseIntPipe) rev: number,
    @Req() req: Request,
  ): Promise<CustomizationView> {
    return this.svc.removeRevision(id, cid, rev, req.user as SessionUser);
  }

  // ---------- customization-docs：台账面四动作（design §6）。写端点 = assertWritable 语义由
  //  service 事务内闸门承担（404 同形/409 停用）；GET 不闸停用。路由多一段静态 docs，与既有
  //  :cid 参数路由无捕获冲突（import 同款静态段优先保险）。 ----------

  @Post(':id/customizations/:cid/docs')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @UseFilters(FileUploadExceptionFilter)
  @UseInterceptors(FileInterceptor('file', docUploadInterceptorOptions))
  uploadDoc(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @UploadedFile() file: MulterFile,
    @Req() req: Request,
  ): Promise<CustomizationDocView> {
    if (!file) throw new BadRequestException('必须提供 file 文件字段');
    return this.svc.docUploadLedger(id, cid, toStaged(file), req.user as SessionUser);
  }

  @Get(':id/customizations/:cid/docs')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  listDocs(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
  ): Promise<CustomizationDocView[]> {
    return this.svc.docListLedger(id, cid);
  }

  /** 流式下载：@Res({passthrough:true}) 手动头 + StreamableFile（框架仍处理异常，QA SSE 先例的贴合同款）。
   *  中文文件名走 RFC 5987（design §4.1）；盘缺 410 由 service 抛出。 */
  @Get(':id/customizations/:cid/docs/:docId/download')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  async downloadDoc(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const d: DocDownload = await this.svc.docDownloadLedger(id, cid, docId);
    res.set({
      'Content-Type': d.contentType ?? 'application/octet-stream',
      'Content-Length': String(d.sizeBytes),
      'Content-Disposition': contentDispositionValue(d.filename),
    });
    return new StreamableFile(d.stream);
  }

  @Delete(':id/customizations/:cid/docs/:docId')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  removeDoc(
    @Param('id', ParseIntPipe) id: number,
    @Param('cid', ParseIntPipe) cid: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Req() req: Request,
  ): Promise<void> {
    return this.svc.docDeleteLedger(id, cid, docId, req.user as SessionUser);
  }
}
