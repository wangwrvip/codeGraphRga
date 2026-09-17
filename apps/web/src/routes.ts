import type { RouteRecordRaw } from 'vue-router';

/** 路由表独立成文件：不 import 创建 router 的副作用（createWebHistory 需要 DOM），
 *  便于在 node 环境下用 createMemoryHistory 直接断言匹配结果（routes.spec.ts）。 */
export const routes: RouteRecordRaw[] = [
  { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
  { path: '/', component: () => import('./views/ProjectListView.vue') },
  { path: '/products', component: () => import('./views/ProductManageView.vue'), meta: { admin: true } },
  { path: '/projects/:id', component: () => import('./views/ProjectDetailView.vue') },
  { path: '/search', component: () => import('./views/SearchView.vue') },
  // 必须是具名 + 可选的 `:path(.*)?`：vue-router 4 里裸 `*` 编译出的模式不匹配任何路径
  // （matched 为空 → 整页空白），而 `:path(.*)*` 会得到数组参数、BrowseView 的 routePath() 会渲染出空路径。
  { path: '/browse/:productSlug/:projectSlug/:path(.*)?', component: () => import('./views/BrowseView.vue') },
  { path: '/history/:productSlug/:projectSlug', component: () => import('./views/HistoryView.vue') },
];
