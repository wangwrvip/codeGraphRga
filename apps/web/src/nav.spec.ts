import { describe, expect, it } from 'vitest';
import { resolveActiveMenu } from './nav';

/**
 * 侧栏菜单高亮归一（web-nav-shell）：动态路由归属入口菜单项。
 * 用例与设计文档 §6 的测试策略逐条对应。
 */
describe('resolveActiveMenu（侧栏菜单高亮归一）', () => {
  it('静态页原样返回（自身即菜单项）', () => {
    for (const p of ['/', '/search', '/qa', '/notifications', '/products', '/users']) {
      expect(resolveActiveMenu(p)).toBe(p);
    }
  });

  it('项目详情 / 浏览 / 历史 / diff 归属「项目」菜单（/）', () => {
    expect(resolveActiveMenu('/projects/123')).toBe('/');
    expect(resolveActiveMenu('/browse/a/b/c')).toBe('/');
    expect(resolveActiveMenu('/history/x/y')).toBe('/');
    expect(resolveActiveMenu('/diff/x/y')).toBe('/');
  });

  it('评审详情归属「评审」菜单', () => {
    expect(resolveActiveMenu('/reviews/45')).toBe('/reviews');
  });

  it('/settings/subscriptions 优先于 /settings 前缀（最长前缀优先）', () => {
    expect(resolveActiveMenu('/settings/subscriptions')).toBe('/settings/subscriptions');
    expect(resolveActiveMenu('/settings')).toBe('/settings');
  });

  it('未知路径原样返回', () => {
    expect(resolveActiveMenu('/xyz')).toBe('/xyz');
  });
});
