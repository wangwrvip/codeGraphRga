import { describe, expect, it } from 'vitest';
import {
  collectIndexPaths,
  expandAncestors,
  resolveProjectPath,
  type ProjectPathContext,
} from './file-last-commit';

const ctx = (svnUrl: string, repositoryRoot?: string): ProjectPathContext => ({ svnUrl, repositoryRoot });

describe('resolveProjectPath：项目边界与归一', () => {
  it('项目即仓库根：所有仓库路径都是项目相对路径', () => {
    expect(resolveProjectPath(ctx('https://svn.example/repo', 'https://svn.example/repo'), '/a/b.c')).toBe('a/b.c');
  });

  it('项目子目录：只保留项目前缀下路径，项目根与兄弟目录丢弃', () => {
    const c = ctx('https://svn.example/repo/trunk/proj', 'https://svn.example/repo');
    expect(resolveProjectPath(c, '/trunk/proj/a.c')).toBe('a.c');
    expect(resolveProjectPath(c, '/trunk/proj/src/b.c')).toBe('src/b.c');
    expect(resolveProjectPath(c, '/trunk/proj')).toBeNull();
    expect(resolveProjectPath(c, '/trunk/other/a.c')).toBeNull();
  });

  it('仓库根只有 origin（pathname 为空）：前缀判定仍成立', () => {
    expect(resolveProjectPath(ctx('https://svn.example/repo', 'https://svn.example'), '/repo/a.c')).toBe('a.c');
  });

  it('前导 /、反斜杠、重复 / 与尾随 / 归一', () => {
    const c = ctx('https://svn.example/repo/trunk/proj', 'https://svn.example/repo');
    expect(resolveProjectPath(c, '\\trunk\\proj\\src\\a.c')).toBe('src/a.c');
    expect(resolveProjectPath(c, '//trunk//proj//a.c/')).toBe('a.c');
  });

  it('空输入、空段、. 与 .. 丢弃', () => {
    const c = ctx('https://svn.example/repo', 'https://svn.example/repo');
    expect(resolveProjectPath(c, '')).toBeNull();
    expect(resolveProjectPath(c, '/')).toBeNull();
    expect(resolveProjectPath(c, 'a/./b.c')).toBeNull();
    expect(resolveProjectPath(c, 'a/../b.c')).toBeNull();
    expect(resolveProjectPath(c, 'a//b.c')).toBe('a/b.c');
  });

  it('repositoryRoot 缺失或 svnUrl 非 URL：回退 toProjectRelativePath', () => {
    expect(resolveProjectPath(ctx('https://svn.example/repo/proj'), '/trunk/repo/proj/a.c')).toBe('a.c');
    expect(resolveProjectPath(ctx('/local/repo'), '/a/b.c')).toBe('a/b.c');
  });

  it('svn_url 含损坏百分号编码：不抛错，回退既有语义', () => {
    const c = ctx('https://svn.example/repo%zz/proj', 'https://svn.example/repo%zz');
    expect(() => resolveProjectPath(c, '/a/b.c')).not.toThrow();
  });

  // 解码失败必须返回「无法判定」而不是空数组：`rootSegs=[]` 在「仓库根=主机根」时是合法值，
  // 两者混同会让 hasPrefix 恒真 → projectRepoPath 变成整条 svnUrl 路径 → 项目内路径被误判为
  // 项目外而**静默丢弃**（不抛错、不阻断同步，只是索引缺行，表现为目录显示 —）。
  it('repositoryRoot 编码损坏：不静默丢弃路径，走回退分支', () => {
    const c = ctx('https://svn.example/repo/proj', 'https://svn.example/repo%zz');
    expect(resolveProjectPath(c, '/proj/src/a.c')).not.toBeNull();
  });

  it('svnUrl 编码损坏：走回退分支，不抛错', () => {
    const c = ctx('https://svn.example/repo%zz/proj', 'https://svn.example/repo');
    expect(() => resolveProjectPath(c, '/proj/src/a.c')).not.toThrow();
  });
});

/**
 * `/trunk/` 回退（design 第 7 节最终裁决）：SVN 分支共享 trunk 的祖先提交，
 * 其仓库路径前缀是 `/trunk/` 而非项目 `svn_url` 指向的分支名 → 精确前缀判定不命中。
 *
 * 判据不是「形状像不像项目内路径」，而是**跨提交历史交叉验证**：
 * 去掉 `trunk/` 后的相对路径必须**确实出现在项目的已知路径集合 `knownPaths` 里**
 * （该集合来自该项目 commits.changed_files 的精确前缀命中结果）。
 * 少了这一步会把 trunk 独有的路径（工作副本里根本不存在）也收进索引。
 */
describe('resolveProjectPath：/trunk/ 回退（跨提交交叉验证）', () => {
  const fg100 = ctx('https://svn.example/ramips_dd_app/branches_mt7620', 'https://svn.example/ramips_dd_app');
  const known = new Set(['src/led/sys/Usage.txt', 'src/router/remote_manager/main.c', 'Makefile']);

  it('① 精确前缀命中仍走原路径，语义不变', () => {
    expect(resolveProjectPath(fg100, '/branches_mt7620/src/a.c')).toBe('src/a.c');
    expect(resolveProjectPath(fg100, '/branches_mt7620/src/led/sys/Usage.txt')).toBe('src/led/sys/Usage.txt');
  });

  it('② trunk 前缀 + 相对路径 ∈ knownPaths → 回退命中，返回形态与精确命中一致', () => {
    expect(resolveProjectPath(fg100, '/trunk/src/led/sys/Usage.txt', known)).toBe('src/led/sys/Usage.txt');
    expect(resolveProjectPath(fg100, '/trunk/Makefile', known)).toBe('Makefile');
  });

  it('③ trunk 前缀但不在 knownPaths 里 → null（trunk 独有路径不收，防误收的关键用例）', () => {
    expect(resolveProjectPath(fg100, '/trunk/kernel.src/openswan', known)).toBeNull();
    expect(resolveProjectPath(fg100, '/trunk/fs.src/bin', known)).toBeNull();
  });

  it('④ 非 trunk 的兄弟分支前缀不收', () => {
    expect(resolveProjectPath(fg100, '/branches/other/src/a.c', known)).toBeNull();
    expect(resolveProjectPath(fg100, '/branches/other/src/led/sys/Usage.txt', known)).toBeNull();
  });

  it('⑤ knownPaths 未提供时回退不生效（保守：留给回填补齐）', () => {
    expect(resolveProjectPath(fg100, '/trunk/src/led/sys/Usage.txt')).toBeNull();
    expect(resolveProjectPath(fg100, '/trunk/src/led/sys/Usage.txt', undefined)).toBeNull();
  });

  it('⑤b knownPaths 为空集时回退不生效', () => {
    expect(resolveProjectPath(fg100, '/trunk/src/led/sys/Usage.txt', new Set())).toBeNull();
  });

  it('⑥ 精确前缀优先于回退：项目内路径不会被回退改写', () => {
    // 同一段路径两种前缀都在 knownPaths 里 → 精确前缀命中，返回值与回退形态一致
    const k = new Set(['src/a.c']);
    expect(resolveProjectPath(fg100, '/branches_mt7620/src/a.c', k)).toBe('src/a.c');
    expect(resolveProjectPath(fg100, '/trunk/src/a.c', k)).toBe('src/a.c');
  });

  it('⑦ 项目根本身仍不建索引行（精确判定的项目根语义不受回退影响）', () => {
    expect(resolveProjectPath(fg100, '/branches_mt7620', known)).toBeNull();
  });
});

describe('expandAncestors / collectIndexPaths', () => {
  it('祖先目录逐级展开，不含根', () => {
    expect(expandAncestors('a/b/c.c')).toEqual(['a', 'a/b', 'a/b/c.c']);
    expect(expandAncestors('a.c')).toEqual(['a.c']);
  });

  it('跨路径去重且丢弃项目外路径', () => {
    const c = ctx('https://svn.example/repo/trunk/proj', 'https://svn.example/repo');
    expect(collectIndexPaths(c, ['/trunk/proj/a/b.c', '/trunk/proj/a/b.c', '/trunk/other/x.c']))
      .toEqual(['a', 'a/b.c']);
  });

  // 端到端形态（fg100 实况）：svn_url 指向 branches_mt7620，但祖先提交路径在 /trunk/ 下。
  // 回退命中后其祖先目录必须一并进索引，否则目录行仍显示 —。
  it('fg100 形态：/trunk/ 前缀的祖先提交路径归一为项目相对路径并展开祖先目录', () => {
    const fg100 = ctx('https://svn.example/ramips_dd_app/branches_mt7620', 'https://svn.example/ramips_dd_app');
    const known = new Set(['src/led/sys/Usage.txt']);
    expect(collectIndexPaths(fg100, ['/trunk/src/led/sys/Usage.txt'], known))
      .toEqual(['src', 'src/led', 'src/led/sys', 'src/led/sys/Usage.txt']);
  });

  it('fg100 形态：trunk 独有路径（不在 knownPaths）整条丢弃，祖先也不进索引', () => {
    const fg100 = ctx('https://svn.example/ramips_dd_app/branches_mt7620', 'https://svn.example/ramips_dd_app');
    const known = new Set(['src/led/sys/Usage.txt']);
    expect(collectIndexPaths(fg100, ['/trunk/kernel.src/openswan'], known)).toEqual([]);
  });
});
