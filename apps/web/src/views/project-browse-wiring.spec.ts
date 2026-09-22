import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 项目详情页 GitHub 化 + 文件浏览 History 按钮 + 单文件提交历史的**接线纪律**
 * （本仓 .vue 不做渲染单测，vue-tsc 是模板类型唯一防线，取数/跳转接线由本文件把守，
 *  理由与先例见 review-detail-wiring.spec.ts 文件头）。
 *
 * 背景：历史页 /history/:slugs 此前**存在但无任何入口**（全站没有链接指向它，只能手输
 * URL）——「页面已交付但没人能点到」不会让任何测试失败。本组把三条入口接线钉成断言：
 *   ① 项目详情页 latest commit 行 + 「N 个提交」入口；
 *   ② 文件浏览页右上角 History 按钮（带 path query）；
 *   ③ 历史页读 query.path 做单文件过滤（后端 changed_files 后缀反查）。
 */
describe('项目详情页 GitHub 化接线', () => {
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');
  const browseSrc = readFileSync(join(__dirname, 'BrowseView.vue'), 'utf8');
  const historySrc = readFileSync(join(__dirname, 'HistoryView.vue'), 'utf8');
  const treeSrc = readFileSync(join(__dirname, '..', 'components', 'ProjectFileTree.vue'), 'utf8');

  it('详情页真的取了 latest commit：commits 第一页第一条（page=1&pageSize=1），而不是另造接口', () => {
    expect(detailSrc).toMatch(/\/commits`?,\s*\{\s*params:\s*\{\s*page:\s*1,\s*pageSize:\s*1\s*\}/s);
    expect(detailSrc).toMatch(/page\.items\[0\]/);
  });

  it('latest commit 行有「N 个提交」入口，且跳历史页按 slugs 寻址（与 /browse 同坐标系）', () => {
    expect(detailSrc).toMatch(/个提交/);
    expect(detailSrc).toMatch(/historyUrl/);
    expect(detailSrc).toMatch(/\/history\/\$\{p\.value\?\.productSlug/);
  });

  it('详情页左侧挂文件树、右侧是项目资料栏：ProjectFileTree 拿到本项目的 id 与 slugs', () => {
    expect(detailSrc).toMatch(/import\s+ProjectFileTree\s+from\s+'\.\.\/components\/ProjectFileTree\.vue'/);
    expect(detailSrc).toMatch(/<ProjectFileTree\b[^>]*:project-id="p\.id"/s);
    expect(detailSrc).toMatch(/svnUrl/);
    expect(detailSrc).toMatch(/workdir/);
    // 同步历史时间线仍在（折进右栏 collapse），管理操作按钮保留
    expect(detailSrc).toMatch(/<SyncEventTimeline/);
    expect(detailSrc).toMatch(/trigger\('sync'\)/);
  });

  it('文件浏览页与详情页共用同一棵懒加载树（树逻辑抽在组件里，页面不再各写一份）', () => {
    expect(browseSrc).toMatch(/import\s+ProjectFileTree\s+from\s'\.\.\/components\/ProjectFileTree\.vue'/);
    expect(browseSrc).toMatch(/<ProjectFileTree\b/s);
    // BrowseView 自身不再有树的加载/点击实现（抽走后残留一份必然漂移）
    expect(browseSrc).not.toMatch(/function loadNode/);
    expect(browseSrc).not.toMatch(/function onNodeClick/);
    expect(treeSrc).toMatch(/\/tree`/);
    expect(treeSrc).toMatch(/\/browse\/\$\{props\.productSlug\}\/\$\{props\.projectSlug\}\/\$\{data\.path\}/);
  });

  it('文件页右上角 History 按钮：带当前文件 path 跳历史页（单文件历史的入口）', () => {
    expect(browseSrc).toMatch(/>History<\/el-button>/);
    expect(browseSrc).toMatch(/function goHistory/);
    // query 必须带 path 且取的是当前路由所指文件，不能是别的来源
    expect(browseSrc).toMatch(/query:\s*\{\s*path:\s*routePath\(\)\s*\}/);
  });

  it('历史页真的消费 query.path：请求带 path 参数、标签可清除回全项目历史', () => {
    expect(historySrc).toMatch(/route\.query\.path/);
    expect(historySrc).toMatch(/params\.path\s*=\s*filePath\.value/);
    expect(historySrc).toMatch(/closable/);
    expect(historySrc).toMatch(/function clearFilePath/);
  });

  it('三个页面互通成环：详情 ↔ 浏览/历史都有「← 项目首页」回链（历史页此前是无入口孤岛）', () => {
    expect(browseSrc).toMatch(/← 项目首页/);
    expect(historySrc).toMatch(/← 项目首页/);
  });
});
