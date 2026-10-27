import { Controller, Post, UploadedFile, UseFilters, UseInterceptors } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { docUploadInterceptorOptions } from './doc-upload-http';
import { FileUploadExceptionFilter } from './file-upload-exception.filter';

/** 真实 multipart 管线（busboy→multer diskStorage→fileFilter→FileInterceptor→filter→controller）：
 *  单元层锁不住的三件事在这里闭环——①transformException 丢 code 后 filter 仍须中文 400；
 *  ②SIZE 中途截断的半截 staging 被过滤器尽力回收；③fileFilter 拒绝发生在落盘前零写入。
 *  探针限值压到 32B（文案是静态裁决值，不随限值变）。 */
@Controller('probe-upload')
class ProbeController {
  @Post()
  @UseFilters(FileUploadExceptionFilter)
  @UseInterceptors(FileInterceptor('file', { ...docUploadInterceptorOptions, limits: { fileSize: 32, files: 1 } }))
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  up(@UploadedFile() _file?: { path: string }) {
    return { received: true };
  }
}

let app: INestApplication;
let root: string;
let prevRoot: string | undefined;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'kb-docup-e2e-'));
  prevRoot = process.env.KB_UPLOAD_ROOT;
  process.env.KB_UPLOAD_ROOT = root;
  app = (await Test.createTestingModule({ controllers: [ProbeController] }).compile()).createNestApplication();
  await app.init();
});
afterAll(async () => {
  await app.close();
  if (prevRoot === undefined) delete process.env.KB_UPLOAD_ROOT;
  else process.env.KB_UPLOAD_ROOT = prevRoot;
  rmSync(root, { recursive: true, force: true });
});

const stagingDir = () => join(root, '.staging');
const listStaging = (): string[] => (existsSync(stagingDir()) ? readdirSync(stagingDir()) : []);
/** 轮询等异步收尾（unlink fire-and-forget、outStream finish）落地，最多 ~2s；返回最终清单 */
const pollFor = async (pred: (l: string[]) => boolean): Promise<string[]> => {
  let last = listStaging();
  for (let i = 0; i < 100 && !pred(last); i++) {
    await new Promise((r) => setTimeout(r, 20));
    last = listStaging();
  }
  return last;
};

describe('multipart 上传管线（真实 HTTP）', () => {
  beforeEach(() => {
    rmSync(stagingDir(), { recursive: true, force: true }); // destination 回调会惰性重建
  });

  it('合法小文件：201，落 .staging/<uuid>（无扩展名）', async () => {
    const res = await request(app.getHttpServer()).post('/probe-upload').attach('file', Buffer.alloc(16, 0x41), 'ok.txt');
    expect(res.status).toBe(201); // Nest POST 默认 201
    expect(res.body).toEqual({ received: true });
    const entries = await pollFor((l) => l.length === 1);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('超限（>32B）：400「单个文件不能超过 50MB」，半截 staging 被过滤器回收', async () => {
    const res = await request(app.getHttpServer())
      .post('/probe-upload')
      .attach('file', Buffer.concat([Buffer.from('%PDF'), Buffer.alloc(64, 0x42)]), 'big.pdf');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('单个文件不能超过 50MB');
    expect(await pollFor((l) => l.length === 0)).toEqual([]);
  });

  it('后缀白名单拒绝：400 中文文案且零落盘（fileFilter 先于磁盘写入）', async () => {
    const res = await request(app.getHttpServer()).post('/probe-upload').attach('file', Buffer.alloc(4, 0x41), 'evil.exe');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('不支持的文件类型，仅允许办公文档与常用归档格式');
    expect(await pollFor((l) => l.length === 0)).toEqual([]);
  });

  it('单字段多文件：400「一次只能上传一个文件」，第一份已落盘文件同样回收', async () => {
    const res = await request(app.getHttpServer())
      .post('/probe-upload')
      .attach('file', Buffer.alloc(8, 0x41), 'a.txt')
      .attach('file', Buffer.alloc(8, 0x42), 'b.txt');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('一次只能上传一个文件');
    expect(await pollFor((l) => l.length === 0)).toEqual([]);
  });
});
