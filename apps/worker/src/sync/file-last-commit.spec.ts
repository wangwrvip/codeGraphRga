import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ancestorPrefixes,
  collectIndexPaths,
  collectWorkingCopyPaths,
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
 * `/trunk/` 回退（design 第 9 节最终裁决，取代第 2.2 / 7.4 节的旧裁决）：
 * SVN 分支共享 trunk 的祖先提交，其仓库路径前缀是 `/trunk/` 而非项目 `svn_url`
 * 指向的分支名 → 精确前缀判定不命中。
 *
 * 判据 = **工作副本存在性**：`knownPaths` 是「项目工作副本里实际存在的相对路径集合」，
 * 去掉 `trunk/` 后的相对路径 ∈ 该集合才收。
 *
 * 为什么不用提交史交叉验证（design 第 9.1/9.2 节）：分支创建点（fg100 是 r496）之前
 * 的纯祖先文件**从未在 branch 形态提交里出现过** → 任何以 branch 提交史为基准的
 * 交叉验证都看不到它们 → 索引增量实测为 0。
 */
describe('resolveProjectPath：/trunk/ 回退（工作副本存在性）', () => {
  const fg100 = ctx('https://svn.example/ramips_dd_app/branches_mt7620', 'https://svn.example/ramips_dd_app');
  // 工作副本（branches_mt7620 的检出）里实际存在的相对路径
  const known = new Set(['src/led/sys/Usage.txt', 'src/cy_conf.h', 'src/router/pppd.new/include', 'Makefile']);

  it('① 精确前缀命中仍走原路径，语义不变', () => {
    expect(resolveProjectPath(fg100, '/branches_mt7620/src/a.c')).toBe('src/a.c');
    expect(resolveProjectPath(fg100, '/branches_mt7620/src/led/sys/Usage.txt')).toBe('src/led/sys/Usage.txt');
  });

  it('② trunk 前缀 + 相对路径 ∈ knownPaths（工作副本里有）→ 回退命中，返回形态与精确命中一致', () => {
    expect(resolveProjectPath(fg100, '/trunk/src/led/sys/Usage.txt', known)).toBe('src/led/sys/Usage.txt');
    expect(resolveProjectPath(fg100, '/trunk/src/cy_conf.h', known)).toBe('src/cy_conf.h');
    expect(resolveProjectPath(fg100, '/trunk/Makefile', known)).toBe('Makefile');
  });

  it('③ trunk 前缀但工作副本里没有 → null（trunk 独有路径不收，防误收的关键用例）', () => {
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

describe('resolveProjectPath：嵌套分支布局的祖先前缀回退', () => {
  // 真实形态（fgv100）：^/trunk/NVR_APP/branches/projectMixmultiple
  // → 祖先提交路径是 /trunk/NVR_APP/NVR_UI/...，工作副本根是分支检出，键是 NVR_UI/...
  const fgv100 = ctx(
    'https://svn.example/nvr/trunk/NVR_APP/branches/projectMixmultiple',
    'https://svn.example/nvr',
  );
  const known = new Set(['NVR_UI', 'NVR_UI/nvr100/nvr_qt_ui/CustomSlider.cpp']);

  it('ancestorPrefixes：取 branches/tags 段之前的各级前缀（最长优先），并保留 trunk', () => {
    expect(ancestorPrefixes('trunk/NVR_APP/branches/projectMixmultiple')).toEqual(['trunk/NVR_APP', 'trunk']);
    expect(ancestorPrefixes('trunk/NVR_APP/tags/v1.0')).toEqual(['trunk/NVR_APP', 'trunk']);
    expect(ancestorPrefixes('branches_mt7620')).toEqual(['trunk']);
    expect(ancestorPrefixes('branches/foo')).toEqual(['trunk']);   // marker 在首段：无更具体的祖先前缀
  });

  it('祖先提交路径 /trunk/NVR_APP/... 去前缀后命中工作副本 → 归一', () => {
    expect(resolveProjectPath(fgv100, '/trunk/NVR_APP/NVR_UI/nvr100/nvr_qt_ui/CustomSlider.cpp', known))
      .toBe('NVR_UI/nvr100/nvr_qt_ui/CustomSlider.cpp');
  });

  it('嵌套前缀但工作副本里没有 → null（防误收）', () => {
    expect(resolveProjectPath(fgv100, '/trunk/NVR_APP/OTHER/x.cpp', known)).toBeNull();
    expect(resolveProjectPath(fgv100, '/trunk/OTHER/NVR_UI/nvr100/nvr_qt_ui/CustomSlider.cpp', known)).toBeNull();
  });

  it('精确前缀仍优先：分支自身路径不受影响', () => {
    expect(resolveProjectPath(fgv100, '/trunk/NVR_APP/branches/projectMixmultiple/NVR_UI/x.cpp', known))
      .toBe('NVR_UI/x.cpp');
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

/**
 * 工作副本路径集合的收集（design 第 9.4/9.5 节）：
 * `knownPaths` 必须是**文件系统 readdir** 的结果，**不能**用 codegraph 的 `files` 表
 * （codegraph 不索引 `.txt`/`.md` 等非代码文件 → 会漏掉用户报的那个文件）。
 */
describe('collectWorkingCopyPaths：工作副本路径集合', () => {
  it('递归收集文件与目录的相对路径（跳过隐藏项）', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-wc-'));
    try {
      mkdirSync(join(root, 'src', 'led', 'sys'), { recursive: true });
      writeFileSync(join(root, 'src', 'led', 'sys', 'Usage.txt'), 'x');
      writeFileSync(join(root, 'Makefile'), 'x');
      mkdirSync(join(root, '.codegraph'), { recursive: true });
      writeFileSync(join(root, '.codegraph', 'codegraph.db'), 'x');

      const paths = collectWorkingCopyPaths(root);
      expect(paths.has('src/led/sys/Usage.txt')).toBe(true);
      expect(paths.has('src/led/sys')).toBe(true);
      expect(paths.has('src/led')).toBe(true);
      expect(paths.has('src')).toBe(true);
      expect(paths.has('Makefile')).toBe(true);
      // 隐藏目录不进（browse 的 readdir 也跳过隐藏项）
      expect([...paths].some((p) => p.includes('.codegraph'))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('工作副本不存在 → 返回 undefined（安全降级：回退不生效，行为退回旧逻辑）', () => {
    expect(collectWorkingCopyPaths(join(tmpdir(), 'kb-wc-missing-xyz'))).toBeUndefined();
  });

  it('符号链接按「文件」记入且不递归（避免 .git 之类目录环导致遍历爆炸）', () => {
    const root = mkdtempSync(join(tmpdir(), 'kb-wc-link-'));
    try {
      mkdirSync(join(root, 'real'), { recursive: true });
      writeFileSync(join(root, 'real', 'a.c'), 'x');
      symlinkSync(join(root, 'real'), join(root, 'link-to-dir'));
      symlinkSync(join(root, 'real', 'a.c'), join(root, 'link-to-file.c'));

      const paths = collectWorkingCopyPaths(root);
      expect(paths.has('real/a.c')).toBe(true);
      expect(paths.has('link-to-file.c')).toBe(true);
      // 指向目录的符号链接只作为条目记入，不递归进去
      expect(paths.has('link-to-dir')).toBe(true);
      expect(paths.has('link-to-dir/a.c')).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
