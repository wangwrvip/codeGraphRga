import { api } from './api';

/** 轻量登录态缓存（M-7）：路由守卫与导航共用，避免每个组件重复请求 /auth/me */
export const authState = { role: '' as string, username: '' as string, loaded: false };

export async function ensureAuthState(): Promise<void> {
  if (!authState.loaded) {
    try {
      const me = (await api.get('/auth/me')).data as { role?: string; username?: string };
      authState.role = me.role ?? '';
      authState.username = me.username ?? '';
    } catch {
      authState.role = '';
      authState.username = '';
    }
    authState.loaded = true;
  }
}

export function resetAuthState(): void {
  authState.role = '';
  authState.username = '';
  authState.loaded = false;
}
