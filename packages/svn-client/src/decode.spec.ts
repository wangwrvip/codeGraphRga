import { describe, expect, it, vi } from 'vitest';
import { decodeDiffBuffer, decodeDiffSections } from './decode';

describe('decodeDiffBuffer 编码判定', () => {
  it('纯 ASCII / 合法 UTF-8 原样返回', () => {
    expect(decodeDiffBuffer(Buffer.from('Index: libStore/StoreMgr.c\n'))).toBe('Index: libStore/StoreMgr.c\n');
    // 「中文注释」的 UTF-8 字节（3 字节/字，无坏字 → 不触发 GBK 重解）
    expect(decodeDiffBuffer(Buffer.from('中文注释', 'utf8'))).toBe('中文注释');
  });

  it('GBK 字节解成可读中文', () => {
    // 「中文」的 GBK 编码：D6D0 CEC4；utf-8 宽容解码为 4 个 U+FFFD，密度超阈值 → gbk 重解
    expect(decodeDiffBuffer(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))).toBe('中文');
  });

  it('ascii 混 GBK 注释（评审 diff 的真实形态）整体按 GBK 解', () => {
    // Buffer.from 不支持 gbk 编码，手工构造：「中文注释」= D6D0 CEC4 D7A2 CACD（iconv 核对）
    const gbkBytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xd7, 0xa2, 0xca, 0xcd]);
    const buf = Buffer.concat([Buffer.from('x'.repeat(100)), gbkBytes]);
    const out = decodeDiffBuffer(buf);
    expect(out.startsWith('x'.repeat(100))).toBe(true);
    expect(out).toContain('中文注释');
    expect(out).not.toContain('�');
  });

  it('真 UTF-8 带零星坏字节（密度低于阈值）保留 utf8，不误翻 GBK', () => {
    // 5000 个 ascii + 2 个孤立 0x80：bad=2，2*2000=4000 ≤ 5002 → 不触发重解
    const buf = Buffer.concat([Buffer.alloc(2500, 0x61), Buffer.from([0x80, 0x80]), Buffer.alloc(2500, 0x62)]);
    const out = decodeDiffBuffer(buf);
    expect(out.startsWith('a'.repeat(2500))).toBe(true);
    expect(out).toContain('�'); // 坏字节如实保留为替换符
  });

  it('gbk 解码器不可用（裁剪版 Node）不抛，保留 utf8', () => {
    const real = globalThis.TextDecoder;
    vi.stubGlobal('TextDecoder', class {
      constructor(_encoding: string) { throw new RangeError('Encoding not supported'); }
      decode(): string { throw new Error('unreachable'); }
    });
    try {
      const out = decodeDiffBuffer(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));
      expect(out).toContain('�');
    } finally {
      vi.unstubAllGlobals();
      expect(globalThis.TextDecoder).toBe(real);
    }
  });

  it('NUL 字节被剥除：svn 把 zlib/git 对象当文本 diff 时行里会带 0x00，落到 jsonb 即 \\u0000 被 PG 拒（实测 r4161）', () => {
    const buf = Buffer.concat([
      Buffer.from('Index: .git/objects/a2/484b\n@@ -1 +1 @@\n+abc'),
      Buffer.from([0x00, 0x00]),
      Buffer.from('def\n'),
    ]);
    const out = decodeDiffBuffer(buf);
    expect(out).not.toContain('\0');          // NUL 一律剥除（diff 文本里永无语义）
    expect(out).toContain('+abcdef');         // 其余内容原样
  });
});

describe('decodeDiffSections：按 Index 段逐段解码（混编仓库）', () => {
  // 「中文注释」GBK = D6D0 CEC4 D7A2 CACD；「部署」UTF-8 = E9 83 83 E7 BD B2（下方用 Buffer.from utf8 生成）
  const gbkSection = [
    'Index: lib/dvrMsg.h',
    '===================================================================',
    '@@ -1 +1 @@',
    '+',
  ].join('\n'); // 行尾手工拼 GBK 字节
  const gbkBytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xd7, 0xa2, 0xca, 0xcd]);

  it('GBK 段与 UTF-8 段同块共存：各自按自己的编码解出可读文本（整块二选一做不到——r4161 实测把 .md 解坏）', () => {
    const utf8Section = Buffer.from([
      'Index: docs/DEPLOY.md',
      '===================================================================',
      '@@ -1 +1 @@',
      '+部署指南：交叉编译',
    ].join('\n'), 'utf8');
    const buf = Buffer.concat([
      Buffer.from(gbkSection), gbkBytes, Buffer.from('\n'),
      utf8Section, Buffer.from('\n'),
    ]);
    const out = decodeDiffSections(buf);
    expect(out).toContain('中文注释');        // GBK 段解对
    expect(out).toContain('部署指南：交叉编译'); // UTF-8 段解对
    // 整块对照：decodeDiffBuffer 会把 UTF-8 段解成「部署指南」的形变（主体是 GBK 时）
  });

  it('无 Index 段的输入退化为整块解码（行为与 decodeDiffBuffer 一致）', () => {
    expect(decodeDiffSections(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))).toBe('中文');
  });

  it('段边界字节不丢：每段原文完整保留（含换行与分隔线）', () => {
    const s1 = 'Index: a.c\n===\n@@ -1 +1 @@\n+x\n';
    const s2 = 'Index: b.c\n===\n@@ -1 +1 @@\n+y\n';
    expect(decodeDiffSections(Buffer.from(s1 + s2))).toBe(s1 + s2);
  });
});
