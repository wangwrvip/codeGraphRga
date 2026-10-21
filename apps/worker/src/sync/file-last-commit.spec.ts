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
});
