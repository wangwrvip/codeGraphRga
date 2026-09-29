/** 侧栏菜单当前项归一（web-nav-shell）：最长前缀优先的映射表（顺序即优先级）。 */
const PREFIX_MAP: Array<[prefix: string, menu: string]> = [
  ['/settings/subscriptions', '/settings/subscriptions'],
  ['/settings', '/settings'],
  ['/projects', '/'], ['/browse', '/'], ['/history', '/'], ['/diff', '/'],
  ['/reviews', '/reviews'],
];

/**
 * 路由 path → 应高亮的菜单项 index。
 * 命中前缀返回归属菜单项；未命中（/、/search、/qa、/notifications、/products、/users）返回 path 原样自高亮。
 * 匹配带边界：path 等于 prefix 或以 `prefix + '/'` 开头才算命中。
 */
export function resolveActiveMenu(path: string): string {
  for (const [prefix, menu] of PREFIX_MAP) {
    if (path === prefix || path.startsWith(prefix + '/')) return menu;
  }
  return path;
}
