import { ArgumentsHost, BadRequestException, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { unlink } from 'node:fs';
import { join } from 'node:path';
import { resolveUploadRoot } from './doc-storage.service';

/** multer 错误判别（design §2.1：Nest 默认 413/英文 → 中文 400）。两条路都认：
 *  ①原生 MulterError 的 `code` 鸭子判定（multer 无类型，不 import MulterError）；
 *  ②转换后签名——FileInterceptor 的 transformException 会先把它换成 HttpException 且丢掉
 *  code（platform-express multer.utils.js 实证：LIMIT_FILE_SIZE→413 'File too large'、
 *  LIMIT_FILE_COUNT/LIMIT_UNEXPECTED_FILE→400 'Too many files'/'Unexpected field'），
 *  只认 code 时本 filter 在真实管线里命不中。中文 service 异常消息不与英文 multer 消息冲突。 */
function isLimitFileSize(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'LIMIT_FILE_SIZE') return true;
  return err instanceof HttpException && err.getStatus() === HttpStatus.PAYLOAD_TOO_LARGE && err.message === 'File too large';
}

function isLimitCount(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') return true;
  return err instanceof BadRequestException && (err.message === 'Too many files' || err.message === 'Unexpected field');
}

/** multipart 响应的最小形状（express Response 的本域用面） */
interface ReplyLike {
  headersSent?: boolean;
  status: (code: number) => { json: (body: unknown) => void };
  end?: () => void;
}

/** multer 错误映射中文 400（写响应版，不是 throw 版——Nest 10/11 的 ExceptionsHandler 对
 *  filter 的同步 throw 零兜底（exceptions-handler.js 裸调 filter.func），throw 只会变
 *  unhandled rejection 且响应永不写回，连 service 的 404/409 都会被挂死）。其余异常按
 *  BaseExceptionFilter 同形回写（HttpException→getResponse()/getStatus；未知→500），语义不变。 */
@Catch()
export class FileUploadExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionsHandler');

  catch(err: unknown, host: ArgumentsHost): void {
    let status: number;
    let body: unknown;
    if (isLimitFileSize(err)) {
      this.reclaimStaging(host);
      status = HttpStatus.BAD_REQUEST;
      body = (new BadRequestException('单个文件不能超过 50MB')).getResponse();
    } else if (isLimitCount(err)) {
      this.reclaimStaging(host); // 单字段多文件：第一份已落盘、第二份触发 unexpected——同样回收
      status = HttpStatus.BAD_REQUEST;
      body = (new BadRequestException('一次只能上传一个文件')).getResponse();
    } else if (err instanceof HttpException) {
      const r = err.getResponse();
      status = err.getStatus();
      body = typeof r === 'object' && r !== null ? r : { statusCode: status, message: r };
    } else {
      status = HttpStatus.INTERNAL_SERVER_ERROR;
      body = { statusCode: status, message: 'Internal server error' };
      this.logger.error(err instanceof Error ? err.stack ?? err.message : String(err));
    }
    this.reply(host.switchToHttp().getResponse<ReplyLike>(), status, body);
  }

  /** BaseExceptionFilter 同款收尾：头已发（流式下载等）就只 end，绝不二次写头 */
  private reply(res: ReplyLike | undefined, status: number, body: unknown): void {
    if (!res) return;
    if (res.headersSent) {
      res.end?.();
      return;
    }
    res.status(status).json(body);
  }

  /** multer 中途失败时已落盘的 `.staging/<uuid>` 尽力回收（upstream 裁决）：fileFilter 拒绝发生在
   *  落盘前零残留；SIZE 截断（multer aborting 分支只 push 不 _removeFile）与单字段多文件（第一份
   *  已落盘）会留半截文件。uuid 由 doc-upload-http 的 filename 回调记在 req 上；Linux 下对在写
   *  fd unlink 安全（写完自动归还空间）。失败静默——24h staging 清扫（Task 6）兜底。 */
  private reclaimStaging(host: ArgumentsHost): void {
    try {
      const req = host.switchToHttp().getRequest<{ __docStagingName?: string }>();
      const name = req?.__docStagingName;
      if (!name) return;
      delete req.__docStagingName;
      unlink(join(resolveUploadRoot(), '.staging', name), () => {});
    } catch {
      // 尽力回收：取不到 req/路径就交给 24h staging 清扫，绝不让清理失败盖掉业务 400
    }
  }
}
