import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 构建脚本的类型检查防线（本用例守护的是「证据是否成立」而非产物）。
 *
 * 背景：`vite build` 走 esbuild，**只剥离类型、不做类型检查**。若 build 脚本只有 `vite build`，
 * 那么「`pnpm --filter @kb/web build` 通过」就**不能**作为 `.vue`/`.ts` 类型正确性的证据
 * （T7 简报 Step 5 曾据此声称类型已验收，实为虚假证据）。
 *
 * 本仓的 .vue 组件不做单测（无组件测试基建），构建期的 `vue-tsc` 是**组件模板与 props 类型
 * 唯一的自动化防线**——它一旦缺失，往组件里接线时的类型错误没有任何红灯。
 */
const webPkg = JSON.parse(
  readFileSync(join(__dirname, '..', 'package.json'), 'utf8'),
) as { scripts: Record<string, string> };

describe('@kb/web 构建脚本', () => {
  it('build 必须先跑 vue-tsc 类型检查（否则 build 通过不构成类型证据）', () => {
    const build = webPkg.scripts.build;
    expect(build).toContain('vue-tsc');
    // 必须是 --noEmit：不能让它写出产物，类型检查与打包是两件事
    expect(build).toContain('--noEmit');
    // 且必须在 vite build 之前（类型不过就不该产出 dist）
    expect(build.indexOf('vue-tsc')).toBeLessThan(build.indexOf('vite build'));
  });
});
