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
});
