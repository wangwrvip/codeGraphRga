import { describe, expect, it } from 'vitest';
import { isValidSlug, projectWorkdir } from './slug';
import { maskUsername } from './mask';

describe('isValidSlug', () => {
  it.each(['fgv100', 'kb-platform', 'a1-b2-c3'])('接受合法 slug %s', (s) => expect(isValidSlug(s)).toBe(true));
  it.each(['FGV100', '-x', 'x-', 'x--y', 'x y', '中文', ''])('拒绝非法 slug %s', (s) => expect(isValidSlug(s)).toBe(false));
});

describe('projectWorkdir', () => {
  it('拼出 products/<产品>/<项目> 规范路径', () =>
    expect(projectWorkdir('/repo/products', 'surveillance', 'fgv100')).toBe('/repo/products/surveillance/fgv100'));
  it('容忍 productsRoot 尾部斜杠', () =>
    expect(projectWorkdir('/repo/products/', 'surveillance', 'fgv100')).toBe('/repo/products/surveillance/fgv100'));
});

describe('maskUsername', () => {
  it('返回首字符 + ***', () => expect(maskUsername('svnuser')).toBe('s***'));
  it('空值返回 null', () => expect(maskUsername(null)).toBeNull());
});
