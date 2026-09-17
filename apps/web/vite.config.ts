import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    // 本机 dev：api 实际端口由 KB_API_PORT 决定（本机 3000 被外部服务占用，dev 用 3100）
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${process.env.KB_API_PORT ?? 3100}`,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),   // api 路由无 /api 前缀（与 nginx 反代语义一致）
      },
    },
  },
});
