import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Req, Res, StreamableFile, UploadedFile, UploadedFiles, UseFilters, UseGuards, UseInterceptors } from '@nestjs/common';
import type { Request, Response } from 'express';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { readFile } from 'node:fs/promises';
import type { MulterFile } from 'multer';
import { DOC_BATCH_MAX_FILES, gridToRows, parseCsv, stripBom, type BatchImportOutcome, type CustomizationDocView } from '@kb/shared';
import { Roles } from '../auth/roles.decorator';
import type { SessionUser } from '../auth/sessions.guard';
import { ProjectAccessGuard } from '../projects/access.guard';
import { CustomizationsService, type ImportOutcome, type CustomizationView, type DocDownload, type BatchFolderItem } from './customizations.service';
import { AddRevisionDto, CreateCustomizationDto, ImportCustomizationsDto, UpdateCustomizationDto } from './dto';
import { docUploadInterceptorOptions, normalizeMultipartFilename, toStaged } from './doc-upload-http';
import { docBatchInterceptorOptions } from './doc-batch-http';
import { FileUploadExceptionFilter } from './file-upload-exception.filter';
import { contentDispositionValue } from './doc-storage.service';

/** 批量导入：该相对路径是否就是文件夹根目录的 backlog.csv。
 *  真实 HTTP 形态总带首段文件夹名（webkitRelativePath + preservePath）——`所选/backlog.csv` 2 段；
 *  裸 1 段 `backlog.csv`（手工 curl 无前缀）同样认。与 service 侧剥前缀判定同口径（2026-10-28 实测缺陷修正）。 */
function isRootBacklog(rawPath: string): boolean {
  const segs = String(rawPath ?? '').replace(/\\/g, '/').split('/').filter(Boolean);
  return segs.length <= 2 && segs[segs.length - 1].toLowerCase() === 'backlog.csv';
}

/** 读取并行落盘的 backlog.csv 并转成既有 CSV 导入的行结构（字段校验仍在 service）。
 *  解码与前端 decodeCsvText 同款：UTF-8 严格优先 → GBK 回退（中文 Windows 记事本/Excel
 *  默认 ANSI=GBK，2026-10-28 实测 Node 24 full-ICU 的 TextDecoder('gbk') 完全可用——
 *  此前「Node 不支持 GBK」的判断有误，导致用户被迫另存 UTF-8）；双失败才提示另存。 */
async function readCsvRows(stagingPath: string): Promise<unknown[]> {
  const buf = await readFile(stagingPath);
  let text: string;
  try {
    text = stripBom(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  } catch {
    try {
      text = stripBom(new TextDecoder('gbk', { fatal: true }).decode(buf));
    } catch {
      throw new BadRequestException('backlog.csv 编码无法识别（既不是 UTF-8 也不是 GBK），请用记事本另存为 ANSI 或「CSV UTF-8」后重试');
    }
  }
  try {
    return gridToRows(parseCsv(text));
  } catch (e) {
    throw new BadRequestException((e as Error).message);
  }
}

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

  /**
   * 文件夹批量导入（brief）：前端 `<input webkitdirectory>` 一次性提交文件夹内全部文件，
   * 每份文件的相对路径经 `preservePath` 保进 originalname。路由声明在 `:cid` 之前（静态段优先）。
   * 字段名 `files`；路径安全、总量闸、归属匹配与逐文件挂载全在 service。
   */
  @Post(':id/customizations/docs/import-folder')
  @Roles('admin', 'user')
  @UseGuards(ProjectAccessGuard)
  @UseFilters(FileUploadExceptionFilter)
  @UseInterceptors(FilesInterceptor('files', DOC_BATCH_MAX_FILES + 1, docBatchInterceptorOptions))
  async importFolder(
    @Param('id', ParseIntPipe) id: number,
    @UploadedFiles() files: MulterFile[],
    @Req() req: Request,
  ): Promise<BatchImportOutcome> {
    if (!files || files.length === 0) throw new BadRequestException('必须提供 files 文件字段');
    // 包根 filetypes.txt（可选，2026-10-29）：逗号/换行分隔的**追加**后缀（如 crt,key,pem）——
    // 白名单 = 环境变量/内置默认 ∪ 本文件声明。只认根目录（与 backlog.csv 同层）。
    const extraExts: string[] = [];
    const ftFile = files.find((f) => {
      const segs = String(f.originalname ?? '').replaceAll('\\', '/').split('/').filter(Boolean);
      return segs.length <= 2 && segs[segs.length - 1].toLowerCase() === 'filetypes.txt';
    });
    if (ftFile) {
      // Windows 记事本/PowerShell 生成的可能是 UTF-16（BOM FF FE）——按 UTF-8 读会得 'c\0r\0t'。
      // 检测 BOM 并用对应解码；UTF-16LE 的 ASCII 内容去掉 BOM 与 \x00 后即正常文本（实用兜底）。
      const buf = await readFile(ftFile.path);
      let text: string;
      if (buf[0] === 0xff && buf[1] === 0xfe) {
        text = new TextDecoder('utf-16le').decode(buf.subarray(2));
      } else if (buf[0] === 0xfe && buf[1] === 0xff) {
        text = new TextDecoder('utf-16be').decode(buf.subarray(2));
      } else {
        text = buf.toString('utf8');
      }
      const raw = text.replaceAll('\x00', '').replaceAll(',', '\n');
      for (const tok of raw.split('\n')) {
        const line = tok.trim();
        if (line.startsWith('#')) continue;   // 注释行
        const e = line.toLowerCase().replace(/^\./, '');
        if (e && !extraExts.includes(e)) extraExts.push(e);
      }
    }
    // backlog.csv 单独读出原文交给既有 CSV 导入（其余文件只登记相对路径与 staging 位置）
    const items = await Promise.all(files.map(async (f) => {
      // path 归一（与展示名同款）：busboy latin1 解读下中文文件夹名/文件名会是 mojibake，
      // 归一后清单与报告回显正常；归属判定本就只看 ASCII 的号/型号/日期段，不受影响
      const staged = toStaged(f);
      if (extraExts.length > 0) staged.extraExts = extraExts;
      const item: BatchFolderItem = { path: normalizeMultipartFilename(f.originalname), staged };
      if (isRootBacklog(f.originalname)) {
        item.csvRows = await readCsvRows(f.path);
      }
      return item;
    }));
    return this.svc.importFolder(id, items, req.user as SessionUser);
  }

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
      // 批量导入的 filename 可能含子目录（`水文版本/说明.txt`）——下载保存名取末段，浏览器对含 / 的名字兼容性差
      'Content-Disposition': contentDispositionValue(d.filename.split('/').pop() ?? d.filename),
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
