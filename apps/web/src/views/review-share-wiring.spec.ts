import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 评审邮件分享只读模式（review-share-token）的接线纪律。
 *
 * 本仓 .vue 不做渲染单测（无 jsdom/@vue/test-utils），模板由 vue-tsc 把守、接线用源码断言：
 * 任何一环（路由旁路 → 请求头 → 401 不跳登录 → 壳层隐藏 → 操作入口隐藏 → token 从地址栏移除）
 * 被拆掉都不会让别的测试变红，因此在这里逐项钉住。
 */
describe('评审分享只读模式接线', () => {
  const root = join(__dirname, '..', '..');
  const routerSrc = readFileSync(join(root, 'src', 'router.ts'), 'utf8');
  const apiSrc = readFileSync(join(root, 'src', 'api.ts'), 'utf8');
  const appSrc = readFileSync(join(root, 'src', 'App.vue'), 'utf8');
  const detailSrc = readFileSync(join(root, 'src', 'views', 'ReviewDetailView.vue'), 'utf8');
  const panelSrc = readFileSync(join(root, 'src', 'components', 'ReviewFilesPanel.vue'), 'utf8');
  const listSrc = readFileSync(join(root, 'src', 'components', 'ReviewCommentList.vue'), 'utf8');

  it('路由守卫：URL 带 token（或该评审已存 token）→ 跳过 /auth/me 登录检查', () => {
    expect(routerSrc).toMatch(/rememberReviewShareToken\s*\(/);
    expect(routerSrc).toMatch(/reviewShareToken\s*\(/);
    expect(routerSrc).toMatch(/reviewIdFromPath\s*\(/);
    // 放行分支必须在 /auth/me 之前
    expect(routerSrc.indexOf('reviewShareToken(shareReviewId)')).toBeLessThan(routerSrc.indexOf("api.get('/auth/me')"));
  });

  it('axios：评审读请求自动带 token；分享模式 401 不跳登录', () => {
    expect(apiSrc).toMatch(/shareTokenForRequest\s*\(config\.url\)/);
    expect(apiSrc).toMatch(/X-Review-Share-Token/);
    expect(apiSrc).toMatch(/!isShareView\(location\.pathname\)/);
  });

  it('App 壳层：分享页不渲染侧边栏，也不拉登录态与未读角标', () => {
    expect(appSrc).toMatch(/isShareView\(route\.path\)/);
    expect(appSrc).toMatch(/showShell = computed\(\(\) => route\.path !== '\/login' && !shareMode\.value\)/);
    expect(appSrc).toMatch(/route\.path !== '\/login' && !shareMode\.value/);
    expect(appSrc).toMatch(/shareMode\.value\) return/);
  });

  it('详情页：分享模式跳过 /auth/me 与 impact 接口，用详情自带 impact', () => {
    expect(detailSrc).toMatch(/reviewShareToken\(reviewId\)/);
    expect(detailSrc).toMatch(/shareMode\.value \? Promise\.resolve\(\) : loadImpact\(\)/);
    expect(detailSrc).toMatch(/shareMode\.value \? Promise\.resolve\(\) : loadMe\(\)/);
    expect(detailSrc).toMatch(/impact\.value = detail\.value\.impact \?\? null/);
  });

  it('详情页：地址栏 token 读取后移除；失效显示「链接无效或已失效」而不是跳登录', () => {
    expect(detailSrc).toMatch(/stripShareTokenQuery/);
    expect(detailSrc).toMatch(/delete query\.token/);
    expect(detailSrc).toMatch(/router\.replace\(\{ path: route\.path, query \}\)/);
    expect(detailSrc).toMatch(/链接无效或已失效/);
  });

  it('详情页：分享模式隐藏返回、AI 重跑、表决条与评论/文件面板的写入口', () => {
    expect(detailSrc).toMatch(/v-if="!shareMode" link @click="goBack"/);
    expect(detailSrc).toMatch(/isAdmin = computed\(\(\) => !shareMode\.value && authState\.role === 'admin'\)/);
    expect(detailSrc).toMatch(/v-if="!shareMode" class="kb-card gap vote-bar"/);
    expect(detailSrc).toMatch(/:commentable="!shareMode"/);
    expect(detailSrc).toMatch(/:readonly="shareMode"/);
  });

  it('文件面板与评论列表：readonly 关闭浏览跳转、采纳/忽略、编辑/删除与手动写评论', () => {
    expect(panelSrc).toMatch(/readonly\?: boolean/);
    expect(panelSrc).toMatch(/<a v-if="!readonly" class="browse"/);
    expect(listSrc).toMatch(/readonly\?: boolean/);
    expect(listSrc).toMatch(/<span v-if="!readonly" class="ai-actions">/);
    expect(listSrc).toMatch(/v-if="canEdit\(item\.comment\) && !readonly"/);
    expect(listSrc).toMatch(/<div v-if="!readonly" class="group">/);
  });

  it('diff 行内评论：commentable=false 时连「评论这一行」与内联编辑器都不渲染，编辑/删除也不显示', () => {
    const diffSrc = readFileSync(join(root, 'src', 'components', 'DiffViewer.vue'), 'utf8');
    expect(diffSrc).toMatch(/<div v-if="commentable" class="inline-reply">/);
    expect(diffSrc).toMatch(/v-if="commentable && editor && editor\.path === f\.path/);
    expect(diffSrc).toMatch(/if \(!props\.commentable \|\| line === undefined\) return;/);
    expect(diffSrc).toMatch(/props\.commentable === true && canEditComment/);
    // 详情页再加一道：分享模式不向服务端发评论写请求
    expect(detailSrc).toMatch(/if \(shareMode\.value\) \{\s*opError\.value = '分享链接仅可查看，不能发表评论';/);
  });

  it('影响面：readonly 下符号/调用方只显示文本，不提供浏览页跳转与反馈按钮', () => {
    const impactSrc = readFileSync(join(root, 'src', 'components', 'ImpactPanel.vue'), 'utf8');
    expect(impactSrc).toMatch(/readonly\?: boolean/);
    expect(detailSrc).toMatch(/<ImpactPanel v-else :impact="impact" :readonly="shareMode" \/>/);
    expect(impactSrc).toMatch(/<router-link v-if="!readonly"/);
    expect(impactSrc).toMatch(/<el-button v-if="!readonly" link size="small" @click="markInaccurate/);
  });
});
