import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { DOC_MAX_FILE_BYTES } from '@kb/shared';
import { docUploadInterceptorOptions, toStaged, whitelistFileFilter } from './doc-upload-http';

describe('whitelistFileFilter（design §2 ①：落盘前拒绝——零磁盘写入）', () => {
  const run = (originalname?: string) => {
    const cb = vi.fn<(err: Error | null, accept: boolean) => void>();
    whitelistFileFilter({}, { originalname }, cb);
    return cb.mock.calls[0];
  };

  it('白名单后缀放行（含大写→小写归一）', () => {
    expect(run('需求文档.docx')).toEqual([null, true]);
    expect(run('DATA.XLSX')).toEqual([null, true]);
    expect(run('readme.txt')).toEqual([null, true]);
    expect(run('包-2026.zip')).toEqual([null, true]);
  });
  it('非白名单/无后缀/无文件名：cb 收 (BadRequestException, false)——error-first，文案逐字', () => {
    for (const name of ['a.exe', 'archive.tar.gz', 'noext', undefined]) {
      const call = run(name);
      expect(call).toHaveLength(2);
      const [err, accept] = call as [Error, boolean];
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).message).toBe('不支持的文件类型，仅允许办公文档与常用归档格式');
      expect((err as BadRequestException).getStatus()).toBe(400);
      expect(accept).toBe(false);
    }
  });
});

describe('docUploadInterceptorOptions', () => {
  it('limits：50MB 上限 + 单文件（multer 层硬限，service precheck 是独立纵深）', () => {
    expect(DOC_MAX_FILE_BYTES).toBe(52_428_800); // 50 * 1024 * 1024 —— 锁死文案「50MB」的数值锚
    expect(docUploadInterceptorOptions.limits).toEqual({ fileSize: DOC_MAX_FILE_BYTES, files: 1 });
  });
  it('fileFilter 即 whitelistFileFilter（同一函数，不是复制品）', () => {
    expect(docUploadInterceptorOptions.fileFilter).toBe(whitelistFileFilter);
  });
});

// —— 真引擎落盘：multer diskStorage 的 _handleFile 会真正调 destination/filename 回调并写盘 ——
describe('storage 引擎（diskStorage 回调契约：.staging/<uuid> 无扩展名 + 内容保真）', () => {
  let root: string;
  let prevRoot: string | undefined;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'kb-docup-http-'));
    prevRoot = process.env.KB_UPLOAD_ROOT;
    process.env.KB_UPLOAD_ROOT = root; // destination 回调实时读 env（装饰期不求值）
  });
  afterAll(() => {
    if (prevRoot === undefined) delete process.env.KB_UPLOAD_ROOT;
    else process.env.KB_UPLOAD_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
  });

  it('_handleFile 落 <root>/.staging/<uuid>，文件无扩展名、内容逐字节一致、size 回报实测；uuid 记到 req 供过滤器回收', async () => {
    const engine = docUploadInterceptorOptions.storage as {
      _handleFile: (
        req: unknown,
        file: { stream: Readable },
        cb: (err: Error | null, info?: { destination: string; filename: string; path: string; size: number }) => void,
      ) => void;
    };
    const payload = Buffer.from('KB-DOC-STAGING-TEST-PAYLOAD');
    const req: { __docStagingName?: string } = {};
    const info = await new Promise<{ destination: string; filename: string; path: string; size: number }>(
      (resolve, reject) => {
        engine._handleFile(req, { stream: Readable.from([payload]) }, (err, i) =>
          err || !i ? reject(err ?? new Error('multer 未回报 info')) : resolve(i),
        );
      },
    );
    expect(info.destination).toBe(join(root, '.staging')); // 惰性 ensure 目录
    expect(info.filename).toMatch(/^[0-9a-f-]{36}$/);
    expect(info.filename.includes('.')).toBe(false); // 无扩展名——最终键由 service 拼装
    expect(info.path).toBe(join(root, '.staging', info.filename));
    expect(readFileSync(info.path)).toEqual(payload);
    expect(info.size).toBe(payload.length);
    expect(req.__docStagingName).toBe(info.filename); // LIMIT 截断回收的定位锚
  });
});

describe('toStaged（multer 落盘对象 → service StagedUpload）', () => {
  it('只取四字段：path/originalname/mimetype/size', () => {
    const out = toStaged({
      fieldname: 'file', originalname: '定制.docx', encoding: '7bit', mimetype: 'application/vnd…wordprocessingml.document',
      size: 104, destination: '/d', filename: 'u1', path: '/d/u1',
    });
    expect(out).toEqual({ path: '/d/u1', originalname: '定制.docx', mimetype: 'application/vnd…wordprocessingml.document', size: 104 });
  });
});
