import { ArgumentsHost, BadRequestException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FileUploadExceptionFilter } from './file-upload-exception.filter';

const filter = new FileUploadExceptionFilter();

type Res = { headersSent?: boolean; status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };

function makeRes(opts: { headersSent?: boolean } = {}): Res {
  const res = { headersSent: opts.headersSent, json: vi.fn(), end: vi.fn() } as unknown as Res;
  res.status = vi.fn(() => res);
  return res;
}

/** host 只给 filter 用到的两个口子；getRequest 可注入任意 req 形状 */
function makeHost(req: unknown = {}, res: Res = makeRes()): ArgumentsHost & { res: Res } {
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as never;
  return Object.assign(host, { res }) as never;
}

const ran = (h: ReturnType<typeof makeHost>, err: unknown) => {
  filter.catch(err, h);
  return h.res;
};

describe('FileUploadExceptionFilter（design §2.1：multer 错误 → 中文 400，写响应不 throw）', () => {
  it('原生 MulterError 形（code 鸭子判定）：SIZE→50MB 文案；COUNT/UNEXPECTED→单文件文案', () => {
    const r1 = makeHost();
    ran(r1, { code: 'LIMIT_FILE_SIZE' });
    expect(r1.res.status).toHaveBeenCalledWith(400);
    expect(r1.res.json).toHaveBeenCalledWith({ statusCode: 400, message: '单个文件不能超过 50MB', error: 'Bad Request' });

    for (const code of ['LIMIT_FILE_COUNT', 'LIMIT_UNEXPECTED_FILE']) {
      const r = makeHost();
      ran(r, { code });
      expect(r.res.status).toHaveBeenCalledWith(400);
      expect(r.res.json).toHaveBeenCalledWith({ statusCode: 400, message: '一次只能上传一个文件', error: 'Bad Request' });
    }
  });

  it('FileInterceptor 转换后形（transformException 丢 code，platform-express 实证）：413/File too large→50MB；400/Too many files|Unexpected field→单文件', () => {
    const r1 = makeHost();
    ran(r1, new PayloadTooLargeException('File too large'));
    expect(r1.res.status).toHaveBeenCalledWith(400);
    expect(r1.res.json).toHaveBeenCalledWith({ statusCode: 400, message: '单个文件不能超过 50MB', error: 'Bad Request' });

    for (const msg of ['Too many files', 'Unexpected field']) {
      const r = makeHost();
      ran(r, new BadRequestException(msg));
      expect(r.res.status).toHaveBeenCalledWith(400);
      expect(r.res.json).toHaveBeenCalledWith({ statusCode: 400, message: '一次只能上传一个文件', error: 'Bad Request' });
    }
  });

  it('其余异常按 Nest 默认形回写（同 status 同 body，不 throw——sync throw 在 ExceptionsHandler 无人兜底）', () => {
    const r1 = makeHost();
    ran(r1, new NotFoundException('文档不存在'));
    expect(r1.res.status).toHaveBeenCalledWith(404);
    expect(r1.res.json).toHaveBeenCalledWith({ statusCode: 404, message: '文档不存在', error: 'Not Found' });

    const r2 = makeHost();
    ran(r2, new BadRequestException('每条定制最多上传 20 个文档'));
    expect(r2.res.status).toHaveBeenCalledWith(400);
    expect(r2.res.json).toHaveBeenCalledWith({ statusCode: 400, message: '每条定制最多上传 20 个文档', error: 'Bad Request' });

    const r3 = makeHost();
    ran(r3, new Error('boom'));
    expect(r3.res.status).toHaveBeenCalledWith(500);
    expect(r3.res.json).toHaveBeenCalledWith({ statusCode: 500, message: 'Internal server error' });

    const r4 = makeHost();
    ran(r4, null); // code 读取 null 安全 → 未知分支
    expect(r4.res.status).toHaveBeenCalledWith(500);
  });

  it('头已发（headersSent）：只 end 不再写头——流式响应中断时的 BaseExceptionFilter 同款收尾', () => {
    const r = makeRes({ headersSent: true });
    const h = makeHost({}, r);
    ran(h, { code: 'LIMIT_FILE_SIZE' });
    expect(r.status).not.toHaveBeenCalled();
    expect(r.json).not.toHaveBeenCalled();
    expect(r.end).toHaveBeenCalled();
  });
});

// ---------- staging 尽力回收（upstream 裁决：multer 中途失败不 _removeFile 半截盘文件） ----------
describe('reclaimStaging', () => {
  let root: string;
  let prevRoot: string | undefined;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'kb-docfilter-'));
    prevRoot = process.env.KB_UPLOAD_ROOT;
    process.env.KB_UPLOAD_ROOT = root;
  });
  afterAll(() => {
    if (prevRoot === undefined) delete process.env.KB_UPLOAD_ROOT;
    else process.env.KB_UPLOAD_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
  });

  it('req 上记了 __docStagingName：回收对应半截文件且照常回 400 中文', async () => {
    mkdirSync(join(root, '.staging'), { recursive: true });
    writeFileSync(join(root, '.staging', 'u-123'), 'half');
    const r = makeRes();
    ran(makeHost({ __docStagingName: 'u-123' }, r), { code: 'LIMIT_FILE_SIZE' });
    expect(r.status).toHaveBeenCalledWith(400);
    for (let i = 0; i < 100 && readdirSync(join(root, '.staging')).length > 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20)); // unlink 异步 fire-and-forget，等它落地
    }
    expect(readdirSync(join(root, '.staging'))).toEqual([]);
  });

  it('req 无标记（未到落盘）/ host 取 req 抛异常：不回收也不吞错误——400 照常回写', () => {
    const r1 = makeRes();
    ran(makeHost({}, r1), { code: 'LIMIT_FILE_SIZE' });
    expect(r1.status).toHaveBeenCalledWith(400);

    const brokenHost = { switchToHttp: () => ({ getRequest: () => { throw new Error('no ctx'); }, getResponse: () => makeRes() }) } as never;
    expect(() => filter.catch({ code: 'LIMIT_FILE_SIZE' }, brokenHost)).not.toThrow();
  });
});
