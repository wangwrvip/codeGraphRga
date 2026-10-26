import { describe, expect, it } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { routes } from './routes';

/** 定位链接（/browse/<product>/<project>/<path>#L<n>）是检索→浏览链路与对外分享的入口，
 *  路由匹配坏了整条链路在浏览器里就是空白页——而 vite 的 SPA fallback 对任何路径都回 200，
 *  curl 级别的「路由可达」检查发现不了。此用例锁定 URL 契约。 */
const router = createRouter({ history: createMemoryHistory(), routes });

describe('路由匹配', () => {
  it('定位链接 /browse/<product>/<project>/<path> 命中 BrowseView，path 为字符串', () => {
    const r = router.resolve('/browse/surveillance/fgv100/libStore/StorePicMgr.c');
    expect(r.matched).toHaveLength(1);
    expect(r.name).toBeUndefined();
    expect(r.params).toMatchObject({ productSlug: 'surveillance', projectSlug: 'fgv100' });
    // 必须是字符串：BrowseView 的 routePath() 直接当路径用；数组（:path(.*)*）会渲染出空路径
    expect(r.params.path).toBe('libStore/StorePicMgr.c');
  });

  it('带 #L 行定位的链接同样命中且 hash 保留', () => {
    const r = router.resolve('/browse/surveillance/fgv100/libStore/StorePicMgr.c#L513');
    expect(r.matched).toHaveLength(1);
    expect(r.params.path).toBe('libStore/StorePicMgr.c');
    expect(r.hash).toBe('#L513');
  });

  it('根层（无子路径）也命中且 path 为空串', () => {
    const r = router.resolve('/browse/surveillance/fgv100');
    expect(r.matched).toHaveLength(1);
    expect(r.params.path ?? '').toBe('');
  });

  it('多级子目录路径完整保留', () => {
    const r = router.resolve('/browse/surveillance/fgv100/a/b/c/d.c');
    expect(r.params.path).toBe('a/b/c/d.c');
  });

  it('/search 与 /history/<product>/<project> 命中', () => {
    expect(router.resolve('/search').matched).toHaveLength(1);
    const h = router.resolve('/history/surveillance/fgv100');
    expect(h.matched).toHaveLength(1);
    expect(h.params).toMatchObject({ productSlug: 'surveillance', projectSlug: 'fgv100' });
  });

  it('/diff/<product>/<project> 命中 CommitDiffView 且不被 /browse 通配解释（query 形态由页面自校验）', () => {
    const r = router.resolve('/diff/surveillance/fgv100');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/diff/:productSlug/:projectSlug');
    expect(r.params).toMatchObject({ productSlug: 'surveillance', projectSlug: 'fgv100' });
    expect(String(r.matched[0].components?.default)).toContain('CommitDiffView');
  });
});

/** 评审页（T15）的路由契约。
 *
 *  这里的四条断言钉的**不是**「/reviews 存在」这么弱的东西，而是它与 `/browse/...` 通配路由的
 * 相对顺序：`/browse/:productSlug/:projectSlug/:path(.*)?` 是一个能吃下**任意**两段以上路径的通配路由，
 *  而 vue-router 4 按注册顺序取**第一个**匹配项。评审路由一旦排到它后面，
 *  `/reviews/12` 会被解析成「产品 reviews、项目 12、无子路径」→ 静默打开一个不存在的浏览页，
 *  而不是报错：vite 的 SPA fallback 对任何路径都回 200，curl 级别的检查同样发现不了。
 *  这个失败模式在浏览器里表现为空白页/空目录，没有红灯。 */
describe('评审页路由匹配', () => {
  it('/reviews 命中 ReviewListView，且不被 /browse 通配吃掉', () => {
    const r = router.resolve('/reviews');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].components?.default).toBeTypeOf('function');
    expect(r.params).toEqual({});
  });

  it('/reviews/12 命中 ReviewDetailView 且 params.id === "12"', () => {
    const r = router.resolve('/reviews/12');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/reviews/:id');
    expect(r.params.id).toBe('12');
    // 关键：不是被 /browse 解释成「产品 reviews / 项目 12」
    expect(r.params.productSlug).toBeUndefined();
  });

  it('/browse/<product>/<project>/<path> 仍命中 BrowseView（新增路由没有抢走它）', () => {
    const r = router.resolve('/browse/surveillance/fgv100/app/a.c');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/browse/:productSlug/:projectSlug/:path(.*)?');
    expect(r.params.path).toBe('app/a.c');
  });

  /**
   * ⚠ 本用例的「顺序」这一维**不是正确性守卫**：实测（vue-router 4.6.4）把两条 `/reviews` 挪到
   * `/browse/...` 通配**之后**，`resolve('/reviews/12')` 仍匹配 `/reviews/:id`（该版本 scorer 让
   * 静态段优先于参数段）。它保留的实际价值只是「把当前顺序钉住，防止误改」。
   * 真正咬住缺陷的是上面三条匹配断言 —— 把这两条路由整行删掉时，那三条会立刻变红。
   */
  it('路由表里 /reviews 与 /reviews/:id 都排在 /browse/... 通配之前（顺序约定，非正确性守卫）', () => {
    const paths = routes.map((r) => r.path);
    const browse = paths.findIndex((p) => p.startsWith('/browse/'));
    expect(browse).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf('/reviews')).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf('/reviews')).toBeLessThan(browse);
    expect(paths.indexOf('/reviews/:id')).toBeLessThan(browse);
  });
});

/**
 * 订阅设置与通知中心（T16）的路由契约。
 *
 * 这里**只断言匹配结果，不断言顺序**：两条新路径都是静态段（不含参数），与 `/browse/...` 通配的
 * 形状不同；且如前文实测所述，本版本 scorer 让静态段优先于参数段，顺序不是正确性前提。
 * 真正会咬住缺陷的是「路径被删/被改名」——那时下面的 matched 断言立刻变红。
 */
describe('订阅设置与通知中心路由匹配', () => {
  it('/settings/subscriptions 命中订阅设置页', () => {
    const r = router.resolve('/settings/subscriptions');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/settings/subscriptions');
    expect(r.matched[0].components?.default).toBeTypeOf('function');
    expect(r.params).toEqual({});
  });

  it('/notifications 命中通知中心，且不被 /browse 通配吃掉', () => {
    const r = router.resolve('/notifications');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/notifications');
    expect(r.matched[0].components?.default).toBeTypeOf('function');
    // 关键：不是被 /browse 解释成「产品 notifications / 项目 undefined」
    expect(r.params.productSlug).toBeUndefined();
  });

  it('/browse/... 与 /reviews/12 仍各自命中（新增两条静态路由没有抢走既有匹配）', () => {
    expect(router.resolve('/browse/surveillance/fgv100/app/a.c').matched[0].path).toBe('/browse/:productSlug/:projectSlug/:path(.*)?');
    expect(router.resolve('/reviews/12').matched[0].path).toBe('/reviews/:id');
  });
});

/**
 * 问答页（T10）的路由契约：/qa 是静态段（不含参数），与 `/browse/...` 通配形状不同，
 * 同上只断言匹配结果、不断言顺序。组件对象在 node 环境无法 import（不解析 SFC），
 * 改用懒加载工厂的函数源码文本钉住「指向 QaView」这一接线。
 */
describe('问答页路由匹配', () => {
  it('/qa 匹配 QaView', () => {
    const r = router.resolve('/qa');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/qa');
    expect(r.matched[0].components?.default).toBeTypeOf('function');
    // 组件名正确：工厂函数的源码文本里含它指向的 SFC 路径
    expect(String(r.matched[0].components?.default)).toContain('QaView');
  });

  it('/qa 不被 /browse/... 通配解释（resolve matched 的组件名正确）', () => {
    const r = router.resolve('/qa');
    // 若被通配吃掉，会解析成「产品 qa / 项目 undefined」，matched[0].path 是通配模式而非本路径
    expect(r.matched[0].path).toBe('/qa');
    expect(r.params.productSlug).toBeUndefined();
    expect(r.params.projectSlug).toBeUndefined();
  });
});

/**
 * 个人设置页（T6）的路由契约：/settings 是静态段（不含参数），与 `/browse/...` 通配形状不同，
 * 同上只断言匹配结果、不断言顺序。组件对象在 node 环境无法 import（不解析 SFC），
 * 改用懒加载工厂的函数源码文本钉住「指向 SettingsView」这一接线。
 */
describe('个人设置页路由匹配', () => {
  it('/settings 匹配 SettingsView', () => {
    const r = router.resolve('/settings');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/settings');
    expect(r.matched[0].components?.default).toBeTypeOf('function');
    // 组件名正确：工厂函数的源码文本里含它指向的 SFC 路径
    expect(String(r.matched[0].components?.default)).toContain('SettingsView');
  });

  it('/settings 不被 /browse/... 通配解释（resolve matched 的组件名正确）', () => {
    const r = router.resolve('/settings');
    // 若被通配吃掉，会解析成「产品 settings / 项目 undefined」，matched[0].path 是通配模式而非本路径
    expect(r.matched[0].path).toBe('/settings');
    expect(r.params.productSlug).toBeUndefined();
    expect(r.params.projectSlug).toBeUndefined();
  });
  it('/projects/:id/customizations 命中 CustomizationLedgerView 且不被 /browse 通配解释', () => {
    const r = router.resolve('/projects/5/customizations');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/projects/:id/customizations');
    expect(r.params).toMatchObject({ id: '5' });
    expect(String(r.matched[0].components?.default)).toContain('CustomizationLedgerView');
  });
  it('/customization-entry 命中 CustomizationEntryView 且 meta.roles=admin/customizer（录入页准入）', () => {
    const r = router.resolve('/customization-entry');
    expect(r.matched).toHaveLength(1);
    expect(r.matched[0].path).toBe('/customization-entry');
    expect(r.meta.roles).toEqual(['admin', 'customizer']);
    expect(String(r.matched[0].components?.default)).toContain('CustomizationEntryView');
  });

  it('/customization-models 命中 ModelConfigView 且 meta.admin（型号配置 admin-only）', () => {
    const r = router.resolve('/customization-models');
    expect(r.matched).toHaveLength(1);
    expect(r.meta.admin).toBe(true);
    expect(String(r.matched[0].components?.default)).toContain('ModelConfigView');
  });
});


