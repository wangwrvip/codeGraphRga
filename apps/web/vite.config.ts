import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  build: {
    commonjsOptions: {
      // pnpm workspace 的 @kb/shared 经 symlink 解析后的真实路径在 packages/shared，
      // 不在 node_modules 下；rollup 的 commonjs 转换默认只认 node_modules，导致 CJS 的
      // __exportStar 命名导出检测失败（"buildBrowseUrl is not exported"）。把 shared 的
      // dist 纳入转换（web 侧唯一从 shared 导入运行时值的地方是 utils/linkify.ts）。
      include: [/node_modules/, /packages[\\/]shared[\\/]dist/],
    },
  },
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
