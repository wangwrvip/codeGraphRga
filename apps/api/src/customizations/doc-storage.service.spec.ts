import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { DocStorageService } from './doc-storage.service';

// ⚠️ mkdtempSync 必须放 beforeAll：describe.skipIf 的 describe 体收集期也会执行（vitest 2.1.9 实测坑）
let root: string;
let svc: DocStorageService;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'kb-doc-storage-'));
  svc = new DocStorageService(root);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const BAD = (fn: () => unknown) => {
  try { fn(); return 'no-throw'; } catch (e) { return (e as BadRequestException).message; }
};

describe('sanitizeFilename（design §1.2）', () => {
  it('剥路径分量（\\ 与 / 都当分隔符）', () => {
    expect(svc.sanitizeFilename('..\\evil\\a.docx')).toBe('a.docx');
    expect(svc.sanitizeFilename('/etc/passwd')).toBe('passwd');
  });
  it('去控制字符、去尾部点与空格、中文原样保留', () => {
    expect(svc.sanitizeFilename('a\x00b\x1f.docx')).toBe('ab.docx');
    expect(svc.sanitizeFilename('报告.. ')).toBe('报告');
    expect(svc.sanitizeFilename('定制需求文档.doc')).toBe('定制需求文档.doc');
  });
  it('空/./..// 清洗后为空 → 400「文件名无效」', () => {
    expect(BAD(() => svc.sanitizeFilename(''))).toBe('文件名无效');
    expect(BAD(() => svc.sanitizeFilename('...'))).toBe('文件名无效');
    expect(BAD(() => svc.sanitizeFilename('/'))).toBe('文件名无效');
  });
  it('字节长 >255 截断且保留扩展名', () => {
    const long = '很'.repeat(140) + '.docx';   // 140*3=420 字节
    const out = svc.sanitizeFilename(long);
    // 整字符截断不切半个多字节字符：stem 上限 250 字节非 3 的倍数 → 取 249，总计 254
    // （按字节硬切到 255 会造出非法 UTF-8 文件名，PG TEXT 拒插——宁少 1 字节不切字符）
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(255);
    expect(Buffer.byteLength(out)).toBe(254);
    expect(out.endsWith('.docx')).toBe(true);
  });
});

describe('extOf', () => {
  it('小写化；tar.gz 取末段；无扩展名回空串', () => {
    expect(svc.extOf('a.DOCX')).toBe('docx');
    expect(svc.extOf('archive.tar.gz')).toBe('gz');
    expect(svc.extOf('noext')).toBe('');
  });
});

describe('verifyStaging：魔数矩阵（design §3）', () => {
  const stage = (name: string, head: Buffer, pad = 64): string => {
    mkdirSync(join(root, '.staging'), { recursive: true });
    const p = join(root, '.staging', name);
    writeFileSync(p, Buffer.concat([head, Buffer.alloc(pad, 0x41)]));
    return p;
  };
  it.each([
    ['f.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
    ['f.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04])],
    ['f.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d])],
    ['f.7z', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])],
    ['f.rar', Buffer.from([0x52, 0x61, 0x72, 0x21])],
    ['f.txt', Buffer.from('纯文本内容，无魔数要求')],
  ])('%s 正确魔数 → 通过且 sha256 与 node crypto 一致', async (name, head) => {
    const p = stage(name, head as Buffer);
    const out = await svc.verifyStaging(p, svc.extOf(name));
    expect(out.sha256).toBe(createHash('sha256').update(await import('node:fs/promises').then((m) => m.readFile(p))).digest('hex'));
    expect(out.bytes).toBe((head as Buffer).length + 64);
  });
  it.each([
    ['f.docx', Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'zip 容器写成 OLE2 头'],
    ['f.pdf', Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'zip 头冒充 pdf'],
    ['f.doc', Buffer.from([0xd0, 0xcf]), '比魔数还短'],
  ])('%s 魔数不符 → 400「文件内容与扩展名不符」', async (name, head) => {
    const p = stage(name, head as Buffer);
    await expect(svc.verifyStaging(p, svc.extOf(name))).rejects.toMatchObject({ message: '文件内容与扩展名不符' });
  });
  it('文本类伪装：头 4KB 内含 0x00 → 拒；纯文本 5KB → 过', async () => {
    const bad = stage('bin.txt', Buffer.concat([Buffer.from('text'), Buffer.from([0]), Buffer.alloc(5000, 0x42)]), 0);
    await expect(svc.verifyStaging(bad, 'txt')).rejects.toMatchObject({ message: '文件内容与扩展名不符' });
    const ok = stage('ok.txt', Buffer.alloc(5000, 0x43), 0);
    await expect(svc.verifyStaging(ok, 'txt')).resolves.toBeTruthy();
  });
});

describe('commit/absOf（目录布局 design §1.1）', () => {
  it('staging → customizations/<pid>/<cid>/<uuid>.<ext>，嵌套目录自动建', async () => {
    const p = join(root, '.staging', 'u1');
    mkdirSync(join(root, '.staging'), { recursive: true });
    writeFileSync(p, Buffer.from('x'));
    const key = 'customizations/3/42/1f9c0a0b-1111-2222-3333-444455556666.docx';
    await svc.commit(p, key);
    const { statSync, existsSync } = await import('node:fs');
    expect(existsSync(p)).toBe(false);
    expect(statSync(svc.absOf(key)).isFile()).toBe(true);
  });
  it('absOf 越界（../ 逃逸）→ 抛错不返回路径', () => {
    expect(() => svc.absOf('../escape.txt')).toThrow(/越界/);
  });
});
