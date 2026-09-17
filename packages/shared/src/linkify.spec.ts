import { describe, expect, it } from 'vitest';
import { buildBrowseUrl, normalizeRelPath, parseBrowseUrl } from './linkify';

describe('linkify：统一定位链接（唯一生成/解析点）', () => {
  it('build：三元格式 + 行号', () => {
    expect(buildBrowseUrl({ productSlug: 'surveillance', projectSlug: 'fgv100', path: 'libStore/StorePicMgr.c', line: 513 }))
      .toBe('/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513');
  });

  it('build：无行号 / 空路径（项目根）', () => {
    expect(buildBrowseUrl({ productSlug: 'p', projectSlug: 'j', path: 'a/b.c' })).toBe('/browse/p/j/a/b.c');
    expect(buildBrowseUrl({ productSlug: 'p', projectSlug: 'j', path: '', line: 0 })).toBe('/browse/p/j');
  });

  it('build：路径归一化（反斜杠、多余斜杠、首尾斜杠）', () => {
    expect(buildBrowseUrl({ productSlug: 'p', projectSlug: 'j', path: '/a//b\\c/' })).toBe('/browse/p/j/a/b/c');
  });

  it('parse：往返一致', () => {
    const loc = { productSlug: 'surveillance', projectSlug: 'fgv100', path: 'NVR_UI/nvr100/nvr_qt_ui/SoftKeyBoard.cpp', line: 925 };
    expect(parseBrowseUrl(buildBrowseUrl(loc))).toEqual(loc);
  });

  it('parse：无行号、无路径、带查询串', () => {
    expect(parseBrowseUrl('/browse/p/j')).toEqual({ productSlug: 'p', projectSlug: 'j', path: '', line: undefined });
    expect(parseBrowseUrl('/browse/p/j/a/b.c?x=1#L12')).toEqual({ productSlug: 'p', projectSlug: 'j', path: 'a/b.c', line: 12 });
  });

  it('parse：非 browse 链接 → null', () => {
    expect(parseBrowseUrl('/login')).toBeNull();
    expect(parseBrowseUrl('/browse/p')).toBeNull();
    expect(parseBrowseUrl('/projects/3')).toBeNull();
  });

  it('normalizeRelPath 直测', () => {
    expect(normalizeRelPath('\\\\a//b/')).toBe('a/b/');
    expect(normalizeRelPath('/x/')).toBe('x/');
  });
});
