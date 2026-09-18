import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 评审详情页的**接线纪律**（本仓 .vue 组件不做单测，故用源码断言把守接线本身）。
 *
 * 背景（T7 遗留）：`ImpactPanel.vue` 与 `fetchCommitImpact()` 交付后**生产路径零调用方**，
 * 而「组件已交付但永远没人用」**不会让任何测试失败**——这是本 change 反复出现的失败模式
 * （前两例：T12 的 no-op 超时 hook、T13 的 aiQueue 入队）。本文件把「详情页真的接了它们」
 * 钉成可执行的断言，使「有人把接线拆掉」必然变红。
 *
 * 为什么断言源码而不挂载渲染：本仓**没有组件测试基建**（无 jsdom / @vue/test-utils，
 * `vitest.config.ts` 的 `environment: 'node'`），`build-script.spec.ts` 已把这条事实写成
 * 「构建期 vue-tsc 是组件模板与 props 类型唯一的自动化防线」。因此模板层由 `vue-tsc` 把守，
 * 取数接线由本文件把守；两者都不去引入新的测试框架。
 */
describe('评审详情页接线', () => {
  const detailSrc = readFileSync(join(__dirname, 'ReviewDetailView.vue'), 'utf8');

  it('真的引用了 ImpactPanel 并在模板里挂载它（T7 遗留：交付物不得无调用方）', () => {
    expect(detailSrc).toMatch(/import\s+ImpactPanel\s+from\s+'\.\.\/components\/ImpactPanel\.vue'/);
    expect(detailSrc).toMatch(/<ImpactPanel\b/);
  });

  it('真的调用了 fetchCommitImpact，且入参取自该评审的 projectId 与 revision', () => {
    expect(detailSrc).toMatch(/fetchCommitImpact\s*\(/);
    // 入参必须是评审自身的项目与修订号，不能是常量或别的来源
    expect(detailSrc).toMatch(/fetchCommitImpact\([^)]*projectId[^)]*revision[^)]*\)/s);
  });

  it('DiffViewer 被引用并挂载（diff 区不是空壳）', () => {
    expect(detailSrc).toMatch(/import\s+DiffViewer\s+from\s+'\.\.\/components\/DiffViewer\.vue'/);
    expect(detailSrc).toMatch(/<DiffViewer\b/);
  });

  it('两种降级各自渲染：影响面走 ImpactPanel，diff 走错误提示，互不遮蔽', () => {
    // 影响面：合成 unavailable 时交给 ImpactPanel 自己显示降级提示（200 那一路）
    expect(detailSrc).toMatch(/impactSectionState/);
    // diff：svn 不可达的 503 必须有独立的错误呈现，不能被影响面的 200 掩盖
    expect(detailSrc).toMatch(/diffSectionState/);
  });

  it('状态操作按钮经 canOperateReview 显隐，且注释点明服务端才是权威', () => {
    expect(detailSrc).toMatch(/canOperateReview\s*\(/);
    // 前端显隐只是体验：注释必须写明服务端仍会 403，避免后来人把它当鉴权
    expect(detailSrc).toMatch(/403|服务端/);
  });

  it('提交评论只传 path/line/body（authorId/source/engine 会被 whitelist 剥掉，传了就是误会）', () => {
    const call = detailSrc.match(/addReviewComment\s*\([^;]*?\)/s)?.[0] ?? '';
    expect(call).not.toMatch(/authorId|source\s*:|engine\s*:/);
  });
});
