import { createRouter, createWebHistory } from 'vue-router';
import { api } from './api';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
    { path: '/', component: () => import('./views/ProjectListView.vue') },
    { path: '/products', component: () => import('./views/ProductManageView.vue') },
    { path: '/projects/:id', component: () => import('./views/ProjectDetailView.vue') },
  ],
});

router.beforeEach(async (to) => {
  if (to.meta.public) return true;
  try { await api.get('/auth/me'); return true; } catch { return '/login'; }
});

export default router;
