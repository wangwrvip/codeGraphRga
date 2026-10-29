import { BadRequestException } from '@nestjs/common';
import { diskStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DOC_MAX_FILE_BYTES, resolveDocExtWhitelist } from '@kb/shared';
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
  // 每请求实时读 env：KB_DOC_EXT_WHITELIST 改后重启容器即生效（compose 显式白名单，见 deploy.md）
  if (resolveDocExtWhitelist(process.env.KB_DOC_EXT_WHITELIST).includes(ext)) cb(null, true);
  else cb(new BadRequestException('不支持的文件类型，仅允许办公文档、图片、音视频与常用归档格式'), false);
}

/** FileInterceptor 选项（design §2 ①）：diskStorage 落 `.staging/<uuid>`（无扩展名，最终键 service 拼装）；
 *  destination 回调每次上传惰性 ensure 目录并实时读 env——装饰期不求值 root。
 *  defParamCharset：busboy 1.6 的参数解码字符集。⚠️ multer 2.0.2 实证不透传该选项（index.js 只取
 *  storage/dest/limits/preservePath/fileFilter；make-middleware.js:38 只把 headers/limits/preservePath
 *  传给 Busboy）——本键当前不生效，作为升级到透传版本的护栏保留；2.0.2 下的真实修复是
 *  normalizeMultipartFilename（缺陷#1，fix-task16）。 */
export const docUploadInterceptorOptions = {
  defParamCharset: 'utf-8',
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

/** multipart 文件名归一（缺陷#1，fix-task16）：busboy 1.6 默认按 latin1 解码 multipart 头参数
 *  （defParamCharset:'latin1'），浏览器/curl 按 HTML 规范写入的 UTF-8 原始文件名字节被逐字节误读成
 *  mojibake（如「定制.docx」→「å®å¶.docx」），而 multer 2.0.2 不透传 defParamCharset、无法在解码层
 *  矫正——故在 multipart→service 的消费边界归一：按 latin1 无损还原原始字节，若恰为合法 UTF-8 且含
 *  非 ASCII 字节则重解码为 UTF-8。
 *  - 纯 ASCII：两套解码同形，恒等返回；
 *  - 含 >U+00FF 字符：绝非 latin1 解码产物（单测直给 / 未来 multer 透传修复后的正常 UTF-8），
 *    原样保留，防二次变换；
 *  - 原始字节非合法 UTF-8（如 GBK 客户端）：保留原解读，与修复前同形、不更糟。 */
export function normalizeMultipartFilename(name: string): string {
  if (/[^\u0000-\u00ff]/.test(name)) return name;
  const bytes = Buffer.from(name, 'latin1');
  if (!bytes.some((b) => b > 0x7f)) return name;
  const decoded = bytes.toString('utf8');
  return Buffer.from(decoded, 'utf8').equals(bytes) ? decoded : name;
}

/** multer 落盘对象 → service 的 StagedUpload（originalname 经 latin1→utf8 归一） */
export function toStaged(file: MulterFile): StagedUpload {
  return { path: file.path, originalname: normalizeMultipartFilename(file.originalname), mimetype: file.mimetype, size: file.size };
}
