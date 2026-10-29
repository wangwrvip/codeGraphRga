import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
    // Office 旧后缀的新容器（2026-10-29：真实存量大量 .xls 实为 xlsx 改后缀，Excel/WPS 均可开）
    ['r.xls', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x0a])],
    ['r.doc', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x0a])],
    ['f.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d])],
    ['f.7z', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])],
    ['f.rar', Buffer.from([0x52, 0x61, 0x72, 0x21])],
    // 图片（2026-10-28 扩）
    ['f.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ['f.jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe1])],
    ['f.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ['f.bmp', Buffer.from([0x42, 0x4d, 0x00, 0x00])],
    ['f.gif', Buffer.from('GIF89a')],
    // 音视频（RIFF/EBML/fLaC/OggS；mp4/mp3/bin 无可靠魔数走跳过分支，不在此测）
    ['f.wav', Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00])],
    ['f.avi', Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00])],
    ['f.mkv', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00])],
    ['f.flac', Buffer.from('fLaC')],
    ['f.ogg', Buffer.from('OggS')],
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

describe('sweep：五道闸 + staging 附带清理（design §7）', () => {
  const key = (pid: number, cid: number, name: string) => `customizations/${pid}/${cid}/${name}`;
  const put = (rel: string, bytes = 4): string => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, Buffer.alloc(bytes, 0x41));
    return abs;
  };
  // ⚠️ sweep 扫的是整棵 customizations/ 子树：早前 describe 的 commit 残留与上一用例留下的
  // 文件都会计入本次 scanned/orphan——brief 注明「自建独立子树避免互踩」，对 sweep 而言
  // 隔离 = 每例前重置子树（fuse 的「剩 1 个」、prunedDirs 计数都依赖干净起点）。
  beforeEach(() => {
    rmSync(join(root, 'customizations'), { recursive: true, force: true });
    rmSync(join(root, '.staging'), { recursive: true, force: true });
  });
  it('盘无行删、行有盘留、子树外诱饵不删、空目录修剪、customizations/ 本身保留', async () => {
    const keep = put(key(1, 10, 'keep.docx'));
    const gone = put(key(1, 11, 'gone.docx'));
    const deep = put(key(1, 12, 'x.txt'));             // 另一空目录分支
    put('loose.bin');                                  // 子树外诱饵（root 直下）
    const report = await svc.sweep(new Set([key(1, 10, 'keep.docx')]));
    expect(existsSync(keep)).toBe(true);
    expect(existsSync(gone)).toBe(false);
    expect(existsSync(join(root, 'loose.bin'))).toBe(true);   // 不越 customizations/ 子树
    expect(existsSync(deep)).toBe(false);
    expect(report.deletedFiles).toBe(2);
    expect(report.prunedDirs).toBe(2);                 // customizations/1/11 与 /1/12（/1/10 有保留件；1 与 customizations 本身保留）
    expect(existsSync(join(root, 'customizations'))).toBe(true);
    expect(existsSync(join(root, 'customizations', '1'))).toBe(true);
  });
  it('符号链接：不跟随、不删（lstat 非 regular file 跳过；指向子树外的诱饵真身不丢）', async () => {
    const decoyTarget = join(root, 'loose.bin');       // 子树外真身（root 直下普通文件）
    writeFileSync(decoyTarget, 'x');
    const target = put(key(2, 20, 'real.docx'));
    mkdirSync(join(root, 'customizations', '2', '21'), { recursive: true });
    symlinkSync(target, join(root, key(2, 21, 'link.docx')));      // 指向子树内保留件
    symlinkSync(decoyTarget, join(root, key(2, 21, 'decoy.docx'))); // 诱饵：指向 customizations/ 外
    const report = await svc.sweep(new Set([key(2, 20, 'real.docx')]));
    expect(existsSync(join(root, key(2, 21, 'link.docx'))).toString()).toBe('true');   // 链接仍在
    expect(existsSync(join(root, key(2, 21, 'decoy.docx'))).toString()).toBe('true');
    expect(existsSync(decoyTarget)).toBe(true);        // 未跟随链接删真身
    expect(report.deletedFiles).toBe(0);
  });
  it('保险丝：孤儿满 1000 停（stoppedEarly），删满 1000 个', async () => {
    const dir = join(root, 'customizations', '3');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 1001; i += 1) writeFileSync(join(dir, `o${i}.txt`), 'x');
    const report = await svc.sweep(new Set());
    expect(report.deletedFiles).toBe(1000);
    expect(report.stoppedEarly).toBe(true);
    expect(readdirSync(dir).length).toBe(1);   // 第 1001 个留着，下轮再扫
  }, 120_000);
  it('单点容错（终审 N3）：unlink 撞 ENOENT 跳过不中断整轮，其余照删', async () => {
    const a = put(key(5, 50, 'a.txt'));
    const b = put(key(5, 50, 'b.txt'));
    const c = put(key(5, 51, 'c.txt'));
    // verifyKeys 回调（终审 N1 新增）恰是「walk 之后、unlink 之前」的并发窗口：在此先手动删掉受害者 b，
    // 模拟并发 docDelete——unlink b 将撞 ENOENT，应单条跳过（warn 记录）而非同步抛出中断整轮
    const report = await svc.sweep(new Set(), async (keys) => {
      for (const k of keys) if (k.endsWith('/b.txt')) rmSync(join(root, k));
      return new Set<string>();
    });
    expect(existsSync(a)).toBe(false);   // 其余照删
    expect(existsSync(c)).toBe(false);
    expect(report.deletedFiles).toBe(2); // b 的 ENOENT 跳过不计入 deletedFiles
  });
  it('互斥：清扫中重复触发直接返回 running', async () => {
    mkdirSync(join(root, 'customizations', '4'), { recursive: true });
    writeFileSync(join(root, 'customizations', '4', 'a.txt'), 'x');
    // sweep 置位 sweeping 后让出微任务窗口（实现内一处 await）：未 await 的首轮尚在进行，
    // 紧随的二轮立即拿到 running:true 短路回报——admin 手动触发撞上启动扫即此路径
    const first = svc.sweep(new Set());
    const second = await svc.sweep(new Set());
    expect(second.running).toBe(true);
    expect((await first).running).toBe(false);
  });
  it('.staging 附带清理：仅删 mtime > 24h 的残留，在传新文件不删', async () => {
    mkdirSync(join(root, '.staging'), { recursive: true });
    const fresh = join(root, '.staging', 'fresh');
    const stale = join(root, '.staging', 'stale');
    writeFileSync(fresh, 'x');
    writeFileSync(stale, 'x');
    utimesSync(stale, new Date(Date.now() - 25 * 3600_000), new Date(Date.now() - 25 * 3600_000));
    const report = await svc.sweep(new Set());
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(stale)).toBe(false);
    expect(report.stagingCleaned).toBe(1);
  });
});
