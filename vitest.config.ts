import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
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
    ],
  },
});
