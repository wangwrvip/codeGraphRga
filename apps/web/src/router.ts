import { createRouter, createWebHistory } from 'vue-router';
import { api } from './api';
import { authState, ensureAuthState, resetAuthState } from './auth-state';
import { routes } from './routes';

const router = createRouter({
  history: createWebHistory(),
  routes,
  // 返回/前进（popstate）时还原离开前的滚动位置；正常跳转回顶部。
  // 评审列表由 keep-alive 缓存（见 App.vue），返回时 DOM 未重建、高度立即就绪，
  // savedPosition 能精确落回原位——页码与过滤条件随组件状态一并保留。
  scrollBehavior(_to, _from, savedPosition) {
    return savedPosition ?? { top: 0 };
  },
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
  // customization-entry：录入页准入 admin/customizer（普通 user 回列表，同 meta.admin 口径）
  const allowedRoles = to.meta.roles as string[] | undefined;
  if (allowedRoles) {
    await ensureAuthState();
    if (!allowedRoles.includes(authState.role)) return '/';
  }
  return true;
});

export default router;
