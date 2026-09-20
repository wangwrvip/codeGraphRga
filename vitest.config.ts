import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // 集成用例（*.int.spec.ts）共用同一个 kb_test 库，且各自在 beforeAll/afterAll 里建删夹具
  // （如 browse 删 fgv100、master-key 删所有 cred_enc 非空的项目）。文件级并行会让它们互删对方夹具，
  // 表现为随机 404 / 行查不到；test:int 因此加 --no-file-parallelism 串行执行。改动该命令前请先读这段。
  test: {
    include: ['apps/**/*.spec.ts', 'packages/**/*.spec.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: [
      { find: '@kb/shared', replacement: resolve(__dirname, 'packages/shared/src/index.ts') },
      { find: '@kb/db', replacement: resolve(__dirname, 'packages/db/src/index.ts') },
      { find: '@kb/svn-client', replacement: resolve(__dirname, 'packages/svn-client/src/index.ts') },
      { find: '@kb/codegraph-client', replacement: resolve(__dirname, 'packages/codegraph-client/src/index.ts') },
      { find: '@kb/llm-client', replacement: resolve(__dirname, 'packages/llm-client/src/index.ts') },
      { find: '@kb/kb-core', replacement: resolve(__dirname, 'packages/kb-core/src/index.ts') },
    ],
  },
});
