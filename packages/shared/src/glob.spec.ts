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

  it('** 后紧跟 / 时匹配零层或多层目录（标准 glob 语义，T9 审查 I-1 裁决）', () => {
    // 语义决策留痕：本实现曾把 ** 直译为 .*，于是 'app/**/x.c' 不命中 'app/x.c'、'**/*.c' 漏掉根级 a.c。
    // 使用者（管理端手写 pattern 的人）的直觉来自 gitignore / minimatch / bash globstar，三者都是「零或多层」；
    // 漏匹配正好落在本 change 认定的最坏失败「哑」上（该通知没通知），且该匹配器与评审路由共用。
    // 故改为标准语义：'**/' → '(?:.*/)?'。该用例保留（这里曾有语义决策），只把断言改为标准语义。
    expect(matchPath('app/**/x.c', 'app/x.c')).toBe(true); // 零层
    expect(matchPath('app/**/x.c', 'app/a/x.c')).toBe(true); // 一层
    expect(matchPath('app/**/x.c', 'app/a/b/x.c')).toBe(true); // 多层
    expect(matchPath('app/**/x.c', 'app/a/b/y.c')).toBe(false); // 仍需以 x.c 收口，不吞并相邻字面量
    expect(matchPath('**/*.c', 'a.c')).toBe(true); // 根级文件
    expect(matchPath('**/*.c', 'app/a.c')).toBe(true);
    expect(matchPath('**/video/**', 'video/a.c')).toBe(true); // 目录本身在根级
    expect(matchPath('**/video/**', 'app/video/a.c')).toBe(true);
    expect(matchPath('**/video/**', 'app/videox/a.c')).toBe(false);
  });

  it('** 不紧跟 / 时仍是「跨目录的任意字符」', () => {
    expect(matchPath('app/**', 'app/a/b/c.c')).toBe(true);
    expect(matchPath('app/**', 'app/a.c')).toBe(true);
    expect(matchPath('app/**/x.c', 'app/a.c')).toBe(false); // '**/' 之外的字面量仍须命中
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
