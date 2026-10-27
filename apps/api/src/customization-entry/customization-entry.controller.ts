import {
  BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Req, Res,
  StreamableFile, UploadedFile, UseFilters, UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import type { MulterFile } from 'multer';
import type { CustomizationDocView } from '@kb/shared';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { CustomizationEntryService, type EntryModelOption, type MyCustomizationView } from './customization-entry.service';
import { CreateEntryCustomizationDto, UpdateEntryCustomizationDto } from './dto';
import { docUploadInterceptorOptions, toStaged } from '../customizations/doc-upload-http';
import { FileUploadExceptionFilter } from '../customizations/file-upload-exception.filter';
import { contentDispositionValue } from '../customizations/doc-storage.service';

/** 顶层 /customizations 端点族（customization-entry）：不挂 admin/projects、无 ProjectAccessGuard。
 *  类级 @Roles('admin','customizer')——admin 可代用，普通 user 403（delta spec「准入口径」）。 */
@Controller('customizations')
@Roles('admin', 'customizer')
export class CustomizationEntryController {
  constructor(private readonly svc: CustomizationEntryService) {}

  @Get('models')
  listModels(): Promise<EntryModelOption[]> {
    return this.svc.listModels();
  }

  @Post()
  create(@Body() dto: CreateEntryCustomizationDto, @Req() req: Request): Promise<MyCustomizationView> {
    return this.svc.create(dto, req.user as SessionUser);
  }

  @Get('mine')
  mine(@Req() req: Request): Promise<MyCustomizationView[]> {
    return this.svc.mine(req.user as SessionUser);
  }

  // ---------- customization-docs：录入员面四动作（design §6）。边界 = created_by=当前用户
  //  否则 404 同形「定制条目不存在」（防枚举）；停用 409；GET 不闸停用。
  //  路由声明在 :cid 参数路由（PUT :cid）之前——静态段优先的显式保险（import 同款）。 ----------

  @Post('entries/:cid/docs')
  @UseFilters(FileUploadExceptionFilter)
  @UseInterceptors(FileInterceptor('file', docUploadInterceptorOptions))
  uploadDoc(
    @Param('cid', ParseIntPipe) cid: number,
    @UploadedFile() file: MulterFile,
    @Req() req: Request,
  ): Promise<CustomizationDocView> {
    if (!file) throw new BadRequestException('必须提供 file 文件字段');
    return this.svc.docUpload(cid, toStaged(file), req.user as SessionUser);
  }

  @Get('entries/:cid/docs')
  listDocs(@Param('cid', ParseIntPipe) cid: number, @Req() req: Request): Promise<CustomizationDocView[]> {
    return this.svc.docList(cid, req.user as SessionUser);
  }

  @Get('entries/:cid/docs/:docId/download')
  async downloadDoc(
    @Param('cid', ParseIntPipe) cid: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const d = await this.svc.docDownload(cid, req.user as SessionUser, docId);
    res.set({
      'Content-Type': d.contentType ?? 'application/octet-stream',
      'Content-Length': String(d.sizeBytes),
      'Content-Disposition': contentDispositionValue(d.filename),
    });
    return new StreamableFile(d.stream);
  }

  @Delete('entries/:cid/docs/:docId')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeDoc(
    @Param('cid', ParseIntPipe) cid: number,
    @Param('docId', ParseIntPipe) docId: number,
    @Req() req: Request,
  ): Promise<void> {
    return this.svc.docDelete(cid, req.user as SessionUser, docId);
  }

  @Put(':cid')
  updateOwn(
    @Param('cid', ParseIntPipe) cid: number,
    @Body() dto: UpdateEntryCustomizationDto,
    @Req() req: Request,
  ): Promise<MyCustomizationView> {
    return this.svc.updateOwn(cid, dto, req.user as SessionUser);
  }
}
