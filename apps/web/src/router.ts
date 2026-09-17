import { createRouter, createWebHistory } from 'vue-router';
import { api } from './api';
import { authState, ensureAuthState, resetAuthState } from './auth-state';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', component: () => import('./views/ProjectListView.vue') },
    { path: '/products', component: () => import('./views/ProductManageView.vue'), meta: { admin: true } },
    { path: '/projects/:id', component: () => import('./views/ProjectDetailView.vue') },
    { path: '/search', component: () => import('./views/SearchView.vue') },
    { path: '/browse/:productSlug/:projectSlug/*', component: () => import('./views/BrowseView.vue') },
    { path: '/history/:productSlug/:projectSlug', component: () => import('./views/HistoryView.vue') },
  ],
});

router.beforeEach(async (to) => {
  if (to.meta.public) return true;
  try {
    await api.get('/auth/me');   // 未登录 401 → 跳登录
  } catch {
    resetAuthState();
    return '/login';
  }
  if (to.meta.admin) {
    await ensureAuthState();      // M-7：非 admin 访问管理页直接回列表，避免 403 空页
    if (authState.role !== 'admin') return '/';
  }
  return true;
});

export default router;
