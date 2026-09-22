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

  it('三处文件树的目录/文件行都挂 TreeIcon（GitHub 同款图标 + 颜色区分文件夹与文件）', () => {
    const iconSrc = readFileSync(join(__dirname, '..', 'components', 'TreeIcon.vue'), 'utf8');
    const panelSrc = readFileSync(join(__dirname, '..', 'components', 'ReviewFilesPanel.vue'), 'utf8');
    // 图标本体：目录与文件两种形状 + 两种颜色（蓝/灰）
    expect(iconSrc).toMatch(/kind === 'dir'/);
    expect(iconSrc).toMatch(/tree-icon\.dir \{ fill: #54aeff/);
    expect(iconSrc).toMatch(/tree-icon\.file \{ fill: #656d76/);
    // 评审面板与历史 diff 页：目录行 dir、文件行 file
    expect(panelSrc).toMatch(/<TreeIcon kind="dir" \/>/);
    expect(panelSrc).toMatch(/<TreeIcon kind="file" \/>/);
    expect(readFileSync(join(__dirname, 'CommitDiffView.vue'), 'utf8')).toMatch(/<TreeIcon kind="dir" \/>/);
    // 项目文件树（el-tree）：按 leaf 分流
    expect(treeSrc).toMatch(/data\.leaf \? 'file' : 'dir'/);
  });
});

/**
 * 历史 diff 的按需落库接线（api 容器 svn 必败 E230001，「查看 diff/对比」实时拉永远 503）：
 * api 只读 commit_diffs，未命中入队 commit-diff（宿主 worker 代拉）并回 202——前端必须
 * 把 202 当「排队中」轮询，而不是当错误弹掉。取数逻辑已从历史列表页搬到 diff 详情页
 * （CommitDiffView，评审页同款「左文件树 + 右对比」形态）。本组钉四件事：跳转入口存在、
 * 轮询循环存在、有上限与超时文案、排队期间用户看到的提示来自响应体的 reason。
 */
describe('历史 diff 详情页（CommitDiffView）接线', () => {
  const historySrc = readFileSync(join(__dirname, 'HistoryView.vue'), 'utf8');
  const diffSrc = readFileSync(join(__dirname, 'CommitDiffView.vue'), 'utf8');

  it('历史页「查看 diff / 对比」跳 diff 详情页（/diff/:slugs + query），不再行内展开', () => {
    expect(historySrc).toMatch(/\/diff\/\$\{productSlug\.value\}\/\$\{projectSlug\.value\}/);
    expect(historySrc).toMatch(/function goDiff/);
    expect(historySrc).toMatch(/function goCompare/);
    // 单文件历史模式的 path 透传（详情页返回时带回，过滤态不丢）
    expect(historySrc).toMatch(/function diffQuery/);
    // 行内展开时代的痕迹必须清除（残留一份必然漂移）
    expect(historySrc).not.toMatch(/DiffViewer/);
    expect(historySrc).not.toMatch(/toggleDiff/);
  });

  it('详情页是评审页同款形态：左文件树（复用 buildFileTree 纯函数）+ 右 DiffViewer', () => {
    expect(diffSrc).toMatch(/buildFileTree/);
    expect(diffSrc).toMatch(/flattenFileTree/);
    expect(diffSrc).toMatch(/diffFilesToItems/);
    expect(diffSrc).toMatch(/<DiffViewer v-else :files="\[selectedFile\]" \/>/);
  });

  it('202 分支走轮询：非数组响应（{queued:true}）触发 setTimeout 定时重试，而不是进错误分支', () => {
    expect(diffSrc).toMatch(/Array\.isArray\(r\.data\)/);
    expect(diffSrc).toMatch(/setTimeout\(\s*\(\)\s*=>\s*\{[^}]*fetchDiff/s);
  });

  it('轮询有上限与超时文案（SVN 大 diff 要几十秒，但不能无限转）', () => {
    expect(diffSrc).toMatch(/PULL_MAX_ATTEMPTS/);
    expect(diffSrc).toMatch(/拉取超时/);
  });

  it('排队提示来自响应体 reason；竞态守卫用 loadSeq（重载/卸载后丢弃在飞响应）', () => {
    expect(diffSrc).toMatch(/pulling/);
    expect(diffSrc).toMatch(/r\.data\.reason/);
    expect(diffSrc).toMatch(/seq !== loadSeq/);
    // 单 rev 与 compare 两个端点都在（区间对比与单修订同页）
    expect(diffSrc).toMatch(/\/compare/);
    expect(diffSrc).toMatch(/commits\/\$\{rev\.value\}\/diff/);
  });

  it('单文件模式只看该文件：path 随请求发给 api（两个端点都带），空结果给「无文本差异」文案', () => {
    // 前端把 path 发给 api（api 端按它过滤响应；落库/入队仍是整修订）
    expect(diffSrc).toMatch(/filePath\.value \? \{ path: filePath\.value \} : \{\}/);
    expect(diffSrc).toMatch(/from: from\.value, to: to\.value, \.\.\.params/);
    // 单文件空结果不是「区间没有差异」，是该文件没有文本差异（纯属性变更等）
    expect(diffSrc).toMatch(/纯属性变更/);
    // api 侧接线：controller 读 Query('path') 透传 service，service 在响应面按 path 过滤
    const ctrlSrc = readFileSync(join(__dirname, '..', '..', '..', 'api', 'src', 'history', 'history.controller.ts'), 'utf8');
    const svcSrc = readFileSync(join(__dirname, '..', '..', '..', 'api', 'src', 'history', 'history.service.ts'), 'utf8');
    expect(ctrlSrc).toMatch(/commits\/:rev\/diff[\s\S]*@Query\('path'\) path\?: string/);
    expect(svcSrc).toMatch(/filterByPath\(hit, path\)/);
    expect(svcSrc).toMatch(/f\.path === path/);
  });
});
