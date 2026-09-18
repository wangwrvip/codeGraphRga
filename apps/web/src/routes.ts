import type { RouteRecordRaw } from 'vue-router';

/** 路由表独立成文件：不 import 创建 router 的副作用（createWebHistory 需要 DOM），
 *  便于在 node 环境下用 createMemoryHistory 直接断言匹配结果（routes.spec.ts）。 */
export const routes: RouteRecordRaw[] = [
  { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
  { path: '/', component: () => import('./views/ProjectListView.vue') },
  { path: '/products', component: () => import('./views/ProductManageView.vue'), meta: { admin: true } },
  { path: '/projects/:id', component: () => import('./views/ProjectDetailView.vue') },
  { path: '/search', component: () => import('./views/SearchView.vue') },
  // 评审页（T15）：**必须**排在下一条 `/browse/...` 通配路由之前。vue-router 4 按注册顺序取
  // 第一个匹配项，而 `/browse/:productSlug/:projectSlug/:path(.*)?` 能吃下任意两段以上的路径——
  // 排在它后面时 `/reviews/12` 会被解释成「产品 reviews / 项目 12」→ 静默打开一个不存在的浏览页
  // （vite 的 SPA fallback 对任何路径回 200，curl 级检查也发现不了）。routes.spec.ts 有顺序断言钉它。
  { path: '/reviews', component: () => import('./views/ReviewListView.vue') },
  { path: '/reviews/:id', component: () => import('./views/ReviewDetailView.vue') },
  // 必须是具名 + 可选的 `:path(.*)?`：vue-router 4 里裸 `*` 编译出的模式不匹配任何路径
  // （matched 为空 → 整页空白），而 `:path(.*)*` 会得到数组参数、BrowseView 的 routePath() 会渲染出空路径。
  { path: '/browse/:productSlug/:projectSlug/:path(.*)?', component: () => import('./views/BrowseView.vue') },
  { path: '/history/:productSlug/:projectSlug', component: () => import('./views/HistoryView.vue') },
];
