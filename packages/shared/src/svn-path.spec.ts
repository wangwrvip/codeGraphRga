import { describe, expect, it } from 'vitest';
import { toProjectRelativePath } from './svn-path';

/** 真实 FGV100 的 svn_url（分支 URL：仓库根 /svn/hi_dvr，项目段 trunk/NVR_APP/branches/projectMixmultiple） */
const BRANCH_URL = 'https://h/svn/hi_dvr/trunk/NVR_APP/branches/projectMixmultiple';

describe('toProjectRelativePath：svn diff 的 Index 路径 → 项目相对路径', () => {
  it('仓库根相对路径（Index: trunk/…/项目段/…）剥成项目相对路径', () => {
    expect(toProjectRelativePath(BRANCH_URL, 'trunk/NVR_APP/branches/projectMixmultiple/libStore/StorePicMgr.c')).toBe(
      'libStore/StorePicMgr.c',
    );
  });

  it('仓库根前缀不被误剥：路径不含项目段时原样返回', () => {
    expect(toProjectRelativePath(BRANCH_URL, 'trunk/NVR_APP/other/dvr_pic.c')).toBe('trunk/NVR_APP/other/dvr_pic.c');
  });

  it('已是项目相对路径（svn diff <项目 URL> 的实测形态）→ 空操作', () => {
    expect(toProjectRelativePath(BRANCH_URL, 'libStore/StorePicMgr.c')).toBe('libStore/StorePicMgr.c');
  });

  it('file:// 形态不抛错（new URL 对 file:// 成立），按同一规则剥', () => {
    expect(toProjectRelativePath('file:///tmp/x/repo/trunk', 'trunk/src/a.c')).toBe('src/a.c');
    expect(toProjectRelativePath('file:///tmp/x/repo/trunk', 'src/a.c')).toBe('src/a.c');
  });

  it('反斜杠与重复斜杠归一', () => {
    expect(toProjectRelativePath(BRANCH_URL, 'trunk\\NVR_APP//branches\\projectMixmultiple\\libStore\\\\StorePicMgr.c')).toBe(
      'libStore/StorePicMgr.c',
    );
  });

  it('非 URL / 空 svn_url 不抛错，只做路径归一', () => {
    expect(toProjectRelativePath('', 'a//b\\c.c')).toBe('a/b/c.c');
    expect(toProjectRelativePath('/tmp/not-a-url', 'a//b.c')).toBe('a/b.c');
  });
});
