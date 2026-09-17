import { api } from './api';

/** 轻量登录态缓存（M-7）：路由守卫与导航共用，避免每个组件重复请求 /auth/me */
export const authState = { role: '' as string, loaded: false };

export async function ensureAuthState(): Promise<void> {
  if (!authState.loaded) {
    try {
      authState.role = (await api.get('/auth/me')).data.role ?? '';
    } catch {
      authState.role = '';
    }
    authState.loaded = true;
  }
}

export function resetAuthState(): void {
  authState.role = '';
  authState.loaded = false;
}
