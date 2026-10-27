import { BadRequestException } from '@nestjs/common';
import { diskStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DOC_EXT_WHITELIST, DOC_MAX_FILE_BYTES } from '@kb/shared';
import type { MulterFile } from 'multer';
import { resolveUploadRoot } from './doc-storage.service';
import type { StagedUpload } from './customizations.service';

/** 后缀白名单（小写比较）：在请求体流入前拒绝——零磁盘写入（design §2 ①）。
 *  service 侧 precheckUpload 会再查一遍（独立可测的纵深）。
 *  cb 签名说明：accept 为必填 boolean（platform-express MulterOptions 的 callback 同形，
 *  strictFunctionTypes 下直赋可过）；拒绝路径 cb(err, false) 与 cb(err) 等价——multer
 *  回调 error-first（make-middleware:132 `if (err) return abortWithError(err)`）。 */
export function whitelistFileFilter(
  _req: unknown,
  file: { originalname?: string },
  cb: (err: Error | null, accept: boolean) => void,
): void {
  const i = (file.originalname ?? '').lastIndexOf('.');
  const ext = i >= 0 ? file.originalname!.slice(i + 1).toLowerCase() : '';
  if ((DOC_EXT_WHITELIST as readonly string[]).includes(ext)) cb(null, true);
  else cb(new BadRequestException('不支持的文件类型，仅允许办公文档与常用归档格式'), false);
}

/** FileInterceptor 选项（design §2 ①）：diskStorage 落 `.staging/<uuid>`（无扩展名，最终键 service 拼装）；
 *  destination 回调每次上传惰性 ensure 目录并实时读 env——装饰期不求值 root。 */
export const docUploadInterceptorOptions = {
  storage: diskStorage({
    destination: (_req: unknown, _file: MulterFile, cb: (err: Error | null, dir: string) => void) => {
      const dir = join(resolveUploadRoot(), '.staging');
      mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req: unknown, _file: MulterFile, cb: (err: Error | null, name: string) => void) => {
      const name = randomUUID();
      // 记在 req 上：LIMIT_FILE_SIZE 中途截断时 multer 不回收半截盘文件（disk.js/make-middleware.js
      // 实证：aborting 分支只 push 不 _removeFile），FileUploadExceptionFilter 按它尽力 unlink。
      (req as { __docStagingName?: string }).__docStagingName = name;
      cb(null, name);
    },
  }),
  limits: { fileSize: DOC_MAX_FILE_BYTES, files: 1 },
  fileFilter: whitelistFileFilter,
};

/** multer 落盘对象 → service 的 StagedUpload */
export function toStaged(file: MulterFile): StagedUpload {
  return { path: file.path, originalname: file.originalname, mimetype: file.mimetype, size: file.size };
}
