import { describe, expect, it } from 'vitest';
import { isValidPattern, matchAny, matchPath } from './glob';

describe('glob：订阅过滤与评审路由共用的匹配器', () => {
  it('** 跨目录', () => {
    expect(matchPath('app/**', 'app/a/b/c.c')).toBe(true);
    expect(matchPath('app/**', 'app/a.c')).toBe(true);
  });

  it('* 不跨目录', () => {
    expect(matchPath('app/*.c', 'app/a/b.c')).toBe(false);
    expect(matchPath('app/*.c', 'app/b.c')).toBe(true);
  });

  it('? 匹配单个字符', () => {
    expect(matchPath('app/?.c', 'app/a.c')).toBe(true);
    expect(matchPath('app/?.c', 'app/ab.c')).toBe(false);
  });

  it('目录前缀命中：pattern 指向目录时命中其下全部文件', () => {
    expect(matchPath('app/video', 'app/video/x.c')).toBe(true);
    expect(matchPath('app/video/', 'app/video/deep/x.c')).toBe(true);
  });

  it('空 pattern 恒 true（订阅整个项目）', () => {
    expect(matchPath('', 'app/a.c')).toBe(true);
    expect(matchPath('', '')).toBe(true);
  });

  it('不误命中前缀同名目录', () => {
    expect(matchPath('app/video/**', 'app/videox/a.c')).toBe(false);
    expect(matchPath('app/video', 'app/videox/a.c')).toBe(false);
  });

  it('正则元字符按字面转义（只认 ** * ? 三种元字符）', () => {
    expect(matchPath('app/a+b.c', 'app/a+b.c')).toBe(true);
    expect(matchPath('app/a+b.c', 'app/aab.c')).toBe(false); // '+' 未转义就会命中
    expect(matchPath('app/a.c', 'app/abc')).toBe(false); // '.' 是字面点，不是「任意字符」
    expect(matchPath('app/(x).c', 'app/(x).c')).toBe(true);
    expect(matchPath('app/(x).c', 'app/x.c')).toBe(false);
  });

  it('** 是「跨目录的任意字符」，不吞并相邻字面量', () => {
    // 契约把 ** 直译为 .*：'app/**/x.c' 中间那个 '/' 仍是字面量，故不命中 'app/x.c'
    expect(matchPath('app/**/x.c', 'app/a/x.c')).toBe(true);
    expect(matchPath('app/**/x.c', 'app/x.c')).toBe(false);
  });

  it('路径与 pattern 都按 POSIX 相对路径归一（反斜杠/首部斜杠/重复斜杠）', () => {
    expect(matchPath('app/video/**', '/app/video/a.c')).toBe(true);
    expect(matchPath('app/video/**', 'app//video/a.c')).toBe(true);
    expect(matchPath('app\\video\\**', 'app/video/a.c')).toBe(true);
  });

  it('matchAny：任一命中即 true；非空 pattern + 无文件为 false；空 pattern 恒 true', () => {
    expect(matchAny('app/**', ['x/y.c', 'app/a.c'])).toBe(true);
    expect(matchAny('app/**', ['x/y.c'])).toBe(false);
    expect(matchAny('app/**', [])).toBe(false);
    expect(matchAny('', ['x/y.c'])).toBe(true);
    expect(matchAny('', [])).toBe(true);
  });

  it('isValidPattern：空串与三种元字符合法；NUL/控制符/超长/未支持元字符非法', () => {
    expect(isValidPattern('')).toBe(true);
    expect(isValidPattern('app/**')).toBe(true);
    expect(isValidPattern('app/*.c')).toBe(true);
    expect(isValidPattern('app/?.c')).toBe(true);
    expect(isValidPattern('a'.repeat(512))).toBe(true); // 恰为上限 → 合法
    expect(isValidPattern('a'.repeat(513))).toBe(false);
    expect(isValidPattern('app/' + String.fromCharCode(0))).toBe(false);
    expect(isValidPattern('app/a\nb')).toBe(false);
    expect(isValidPattern('app/{a,b}')).toBe(false); // 不支持 {} （管理端直接判非法）
    expect(isValidPattern('app/[ab].c')).toBe(false); // 不支持 []
  });
});
