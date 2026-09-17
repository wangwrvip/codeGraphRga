import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from './diff-parser';

// 2026-09-17 由 svnadmin 临时仓库 r1→r2 实测捕获的原始 `svn diff -c 2` 输出（tab 保留）
const SAMPLE = [
  'Index: src/calc.c',
  '===================================================================',
  '--- src/calc.c\t(revision 1)',
  '+++ src/calc.c\t(revision 2)',
  '@@ -1,7 +1,7 @@',
  ' int add(int a, int b) {',
  '-    return a + b;',
  '+    return a + b + 1;',
  ' }',
  ' ',
  ' int main(void) {',
  '-    return add(1, 2);',
  '+    return add(2, 3);',
  '}',
  'Index: src/conf.xml',
  '===================================================================',
  '--- src/conf.xml\t(revision 1)',
  '+++ src/conf.xml\t(revision 2)',
  '@@ -1,3 +1,4 @@',
  ' <config>',
  '-  <port>80</port>',
  '+  <port>8080</port>',
  '+  <host>0.0.0.0</host>',
  ' </config>',
  '',
].join('\n');

describe('parseUnifiedDiff：svn unified diff 解析（真实样例）', () => {
  it('多文件：路径/增删行数/块结构', () => {
    const files = parseUnifiedDiff(SAMPLE);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ path: 'src/calc.c', additions: 2, deletions: 2 });
    expect(files[0].hunks).toHaveLength(1);
    expect(files[0].hunks[0]).toMatchObject({ oldStart: 1, oldLines: 7, newStart: 1, newLines: 7 });
    expect(files[0].hunks[0].lines[0]).toEqual({ t: ' ', s: 'int add(int a, int b) {' });
    expect(files[1]).toMatchObject({ path: 'src/conf.xml', additions: 2, deletions: 1 });
    expect(files[1].hunks[0].newLines).toBe(4);
  });

  it('空输出 → 空数组（纯属性提交/无差异）', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });

  it('\\ No newline at end of file 与末尾换行不误计', () => {
    const out = ['Index: x.c', '===================================================================', '--- x.c\t(revision 1)', '+++ x.c\t(revision 2)', '@@ -1 +1 @@', '-a', '\\ No newline at end of file', '+b', ''].join('\n');
    const f = parseUnifiedDiff(out);
    expect(f[0]).toMatchObject({ additions: 1, deletions: 1 });
  });
});
