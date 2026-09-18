import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 影响面类型必须**从 `@kb/shared` 来**，不得在 `api.ts` 手工镜像。
 *
 * 为什么用源码断言而不是类型断言：镜像的漂移是**无声**的——shared 侧变宽（新增可选字段）时，
 * `const x: WebImpact = sharedValue` 仍编译通过，镜像静默吸收差异，类型层面的双向可赋值断言
 * **抓不到**这种单向变宽。web 本就直接 `import type` 自 `@kb/shared`（`ProjectDetailView.vue` 等
 * 5 处既有先例，`package.json` 已声明 `workspace:*`），故镜像没有存在理由。
 */
describe('web 影响面类型同源', () => {
  const apiSrc = readFileSync(join(__dirname, 'api.ts'), 'utf8');

  it('三类型以 re-export 自 @kb/shared 的形式提供', () => {
    expect(apiSrc).toMatch(/export\s+type\s*\{[^}]*CommitImpact[^}]*\}\s*from\s*'@kb\/shared'/);
    expect(apiSrc).toMatch(/export\s+type\s*\{[^}]*ImpactFile[^}]*\}\s*from\s*'@kb\/shared'/);
    expect(apiSrc).toMatch(/export\s+type\s*\{[^}]*ImpactSymbol[^}]*\}\s*from\s*'@kb\/shared'/);
  });

  it('不再手工声明这三者的 interface（镜像会独立漂移）', () => {
    expect(apiSrc).not.toMatch(/export\s+interface\s+CommitImpact\b/);
    expect(apiSrc).not.toMatch(/export\s+interface\s+ImpactFile\b/);
    expect(apiSrc).not.toMatch(/export\s+interface\s+ImpactSymbol\b/);
  });
});
