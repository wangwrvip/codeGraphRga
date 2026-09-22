import { describe, expect, it } from 'vitest';
import { joinSubPath, toProjectRelativePath } from './svn-path';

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

/**
 * joinSubPath：子树 diff 的 Index 路径补回子路径前缀。
 * 实测依据（2026-09-22 fgv100）：`svn diff URL/nvram_redis` 的 Index 是子树锚定相对
 * （`hiredis/x.h`），单文件只打 basename（`CustomSlider.cpp`）——不补前缀的话，
 * 响应面 `f.path === path` 的精确过滤永远对不上。
 */
describe('joinSubPath：子树 diff 路径归一', () => {
  it('子树相对形态补回前缀（目录子树打 `hiredis/x.h` → `nvram_redis/hiredis/x.h`）', () => {
    expect(joinSubPath('nvram_redis', 'hiredis/x.h')).toBe('nvram_redis/hiredis/x.h');
  });

  it('单文件子树只打 basename（`CustomSlider.cpp` → 补全项目相对路径）', () => {
    expect(joinSubPath('NVR_UI/nvr100/nvr_qt_ui/CustomSlider.cpp', 'CustomSlider.cpp')).toBe(
      'NVR_UI/nvr100/nvr_qt_ui/CustomSlider.cpp',
    );
  });

  it('幂等：rel 已带 sub 前缀（仓库根锚定形态剥完后）不重复补；rel 即 sub 本身保持原样', () => {
    expect(joinSubPath('nvram_redis', 'nvram_redis/hiredis/x.h')).toBe('nvram_redis/hiredis/x.h');
    expect(joinSubPath('app_config', 'app_config')).toBe('app_config');
  });

  it('sub 首尾斜杠容忍；空 sub（整修订）原样返回', () => {
    expect(joinSubPath('/nvram_redis/', 'x.h')).toBe('nvram_redis/x.h');
    expect(joinSubPath('', 'libStore/a.c')).toBe('libStore/a.c');
  });
});
