import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** 源码里某个 token 出现了几次（用于钉住逐边界生效的竞态守卫，删任一处即红） */
function countMatches(src: string, re: RegExp): number {
  return Array.from(src.matchAll(re)).length;
}

/** 取 `start` 之后第一个 `{ ... }` 的块内文本（按花括号配对，不依赖缩进/换行） */
function braceBlock(src: string, start: string): string {
  const at = src.indexOf(start);
  if (at < 0) return '';
  const open = src.indexOf('{', at + start.length);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return '';
}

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

  it('详情页挂文件树（右侧可折叠导航）、右侧是项目资料栏：ProjectFileTree 拿到本项目的 id 与 slugs', () => {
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

  it('文件头路径面包屑按 / 分段：前缀跳目录、末段只定位不改路由', () => {
    // 分段来源是当前路由路径逐段（过滤空段，根级文件只有一段，不产生空目录链接）
    expect(browseSrc).toMatch(/routePath\(\)\.split\('\/'\)\.filter\(Boolean\)/);
    expect(browseSrc).toMatch(/pathSegments/);
    expect(browseSrc).toMatch(/function gotoDir\(prefix: string\): void/);
    // 模板按段渲染：非末段可点击跳前缀目录，末段只让左侧树定位
    expect(browseSrc).toMatch(/v-for="\(s, i\) in pathSegments"/);
    expect(browseSrc).toMatch(/@click="gotoDir\(s\.path\)"/);
    expect(browseSrc).toMatch(/treeRef\?\.locate\(s\.path\)/);
    // 旧的整串渲染已移除；裸 {{ routePath }} 渲染的是函数源码（routePath 是普通箭头函数）
    expect(browseSrc).not.toMatch(/<b>\{\{ routePath\(\) \}\}<\/b>/);
    expect(browseSrc).not.toMatch(/\{\{ routePath \}\}/);
    // 首段是项目名：点击离开浏览页进入项目详情（id 来自已加载的 project，不另发请求）
    expect(browseSrc).toMatch(/<router-link v-if="project" :to="projectUrl" class="crumb">\{\{ project\.slug \}\}<\/router-link>/);
    expect(browseSrc).toMatch(/\/projects\/\$\{project\.value\.id\}/);
    // 项目段恒在，路径段前的 / 不再依赖 i > 0（否则会连成 fg100src/Makefile）
    expect(browseSrc).not.toMatch(/v-if="i > 0" class="crumb-sep"/);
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
    expect(iconSrc).toMatch(/tree-icon\.dir \{ fill: var\(--kb-icon-dir\)/);
    expect(iconSrc).toMatch(/tree-icon\.file \{ fill: var\(--kb-icon-file\)/);
    // 评审面板与历史 diff 页：目录行 dir、文件行 file
    expect(panelSrc).toMatch(/<TreeIcon kind="dir" \/>/);
    expect(panelSrc).toMatch(/<TreeIcon kind="file" \/>/);
    expect(readFileSync(join(__dirname, 'CommitDiffView.vue'), 'utf8')).toMatch(/<TreeIcon kind="dir" \/>/);
    // 项目文件树（el-tree）：按 leaf 分流
    expect(treeSrc).toMatch(/data\.leaf \? 'file' : 'dir'/);
  });
});

/**
 * 文本展示面的**限高内滚**：所有「点文件 → 出文本」的面（浏览页整文件、评审面板与
 * 历史 diff 页的 diff 文本）文本区可达数千行，不限高会把整页撑到视口好几倍，页面其余
 * 内容被推没。统一 80vh + 容器内滚动（与左右文件列表的限高同口径）。
 */
describe('文本展示面限高内滚', () => {
  const diffSrc = readFileSync(join(__dirname, '..', 'components', 'DiffViewer.vue'), 'utf8');
  const browseSrc = readFileSync(join(__dirname, 'BrowseView.vue'), 'utf8');
  const treeSrc = readFileSync(join(__dirname, '..', 'components', 'ProjectFileTree.vue'), 'utf8');
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');

  it('DiffViewer（评审面板/历史 diff 页共用）限高 80vh 内滚，滚动中文件头 sticky 可见', () => {
    expect(diffSrc).toMatch(/\.diff \{[^}]*max-height: 80vh;[^}]*overflow-y: auto/s);
    expect(diffSrc).toMatch(/\.file-head \{[^}]*position: sticky; top: 0/s);
  });

  it('DiffViewer 换文件归零滚动位置（面板内滚动后沿用上一文件的偏移会让人以为内容错位）', () => {
    expect(diffSrc).toMatch(/ref="rootEl"/);
    expect(diffSrc).toMatch(/rootEl\.value\?\.scrollTo\(\{ top: 0 \}\)/);
  });

  it('浏览页滚动层是文件头下方的 .pane-body，卡片本身限高不滚动（内容不会钻到文件头底下）', () => {
    // 卡片只负责限高与纵向排布；滚动交给独立容器，裁剪线贴着 file-head 下沿
    expect(browseSrc).toMatch(/\.pane \{[^}]*max-height: 80vh;[^}]*display: flex; flex-direction: column;[^}]*overflow: hidden/s);
    expect(browseSrc).not.toMatch(/\.pane \{[^}]*overflow-y: auto/s);
    // 唯一滚动层
    expect(browseSrc).toMatch(/\.pane-body \{[^}]*overflow-y: auto/s);
    // 文件头回到正常流：不再 sticky，且不被压缩
    expect(browseSrc).toMatch(/\.file-head \{[^}]*flex: none/s);
    expect(browseSrc).not.toMatch(/\.file-head \{[^}]*position: sticky/s);
    // 模板：file-head 在 .pane-body 之前，说明滚动体不含文件头
    expect(browseSrc).toMatch(/<div v-if="showHead" class="file-head">[\s\S]*?<div class="pane-body">/);
  });

  it('共享文件树自带 80vh 内滚容器（只包树不包过滤框），页面层不再叠第二层滚动', () => {
    // 组件滚动契约：.pft > .filter + .tree-scroll > .tree（Task 5 的定位/展开依赖这两个选择器）
    expect(treeSrc).toMatch(/<div class="tree-scroll">\s*<el-tree/s);
    const scrollRule = treeSrc.match(/\.tree-scroll \{[^}]*\}/s)?.[0] ?? '';
    expect(scrollRule).toContain('max-height: 80vh;');
    expect(scrollRule).toContain('overflow-y: auto;');
    // 详情页 .tree-nav 只负责边框/内边距/圆角；max-height/overflow 全交给组件内滚动（双层滚动会互相打架）
    const treeNavRule = detailSrc.match(/\.tree-nav \{[^}]*\}/s)?.[0] ?? '';
    expect(treeNavRule).toMatch(/border:/);
    expect(treeNavRule).toMatch(/border-radius:/);
    expect(treeNavRule).toMatch(/padding:/);
    expect(treeNavRule).not.toMatch(/max-height|overflow/);
  });
});

/**
 * 文件树定位能力：/browse/:slugs/*path 直接进深层文件时，左侧懒加载树必须能沿路径逐级
 * 展开并选中目标行（否则用户从 History/外链进来只看到根层目录，右侧有文件、左侧没定位）。
 * 组件对外只暴露 locate(path)，内部用 el-tree 的 getNode/setCurrentKey 完成展开与高亮；
 * 本组把「暴露契约 + 浏览页接线」钉住，返回值（TreeNode）留给目录/文件分流消费。
 */
describe('文件树定位能力', () => {
  const browseSrc = readFileSync(join(__dirname, 'BrowseView.vue'), 'utf8');
  const treeSrc = readFileSync(join(__dirname, '..', 'components', 'ProjectFileTree.vue'), 'utf8');

  it('树组件暴露 locate(path)：getNode/setCurrentKey 逐级展开、选中并在树容器内滚入视野，返回 TreeNode 或 null', () => {
    expect(treeSrc).toMatch(/export interface TreeNode \{[^}]*\}/s);
    expect(treeSrc).toMatch(/async function locate\(path: string\): Promise<TreeNode \| null>/);
    expect(treeSrc).toMatch(/getNode\(/);
    expect(treeSrc).toMatch(/setCurrentKey\(/);
    // 懒加载 Node 实例没有 $el（element-plus 2.14.5）：滚动必须查真实 DOM 行（data-key = node-key 路径）
    expect(treeSrc).toContain('treeRef.value?.$el');
    expect(treeSrc).toMatch(/\[data-key\]/);
    // 滚动动作本体：定位到滚动容器后直接设 scrollTop（scrollIntoView 的 nearest 会被钳到 0）
    expect(treeSrc).toMatch(/function scrollRowIntoView\(/);
    expect(treeSrc).toMatch(/scrollEl\.scrollTop = next/);
    expect(treeSrc).not.toMatch(/target\.\$el/);
    expect(treeSrc).toMatch(/defineExpose\(\{ locate \}\)/);
  });

  it('expand 回调等待有超时兜底：loadData 失败或节点 loading 时 locate 不会永不 settle', () => {
    // 超时助手 + 常量（毫秒）
    expect(treeSrc).toMatch(/function waitForExpand\(node: TreeNodeInstance\): Promise<void>/);
    expect(treeSrc).toMatch(/const EXPAND_TIMEOUT_MS = \d+/);
    expect(treeSrc).toMatch(/setTimeout\(done, EXPAND_TIMEOUT_MS\)/);
    // locate 里两处展开都走有界等待，不再裸等 expand 回调
    expect(treeSrc).toMatch(/await waitForExpand\(node\)/);
    expect(treeSrc).toMatch(/await waitForExpand\(target\)/);
    expect(treeSrc).not.toMatch(/\.expand\(\(\) => resolve\(\)\)/);
    // 根层等待预算与其它等待同量级（冷启动/慢后端不能 ~450ms 就静默丢失定位）
    expect(treeSrc).toMatch(/const ROOT_NODE_TIMEOUT_MS = \d+/);
    expect(treeSrc).toMatch(/Date\.now\(\) \+ ROOT_NODE_TIMEOUT_MS/);
  });

  it('locate 可取消：入口自增 locateSeq，每个 await 之后检查过期，过期不再选中/滚动/继续展开', () => {
    const locateBlock = treeSrc.match(/async function locate[\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(locateBlock).toMatch(/const mySeq = \+\+locateSeq/);
    // 根层等待、每级展开、目标展开、nextTick、行渲染、稳定等待之后都要检查
    expect(countMatches(locateBlock, /if \(mySeq !== locateSeq\) return null;/g)).toBeGreaterThanOrEqual(6);
    expect(locateBlock).toMatch(/waitForNode\(segments\[0\], \(\) => mySeq !== locateSeq\)/);
    // 选中前已至少有一次过期检查；滚动前必须再过一次（过期定位不得改高亮/视野）
    const firstStale = locateBlock.indexOf('mySeq !== locateSeq');
    const lastStale = locateBlock.lastIndexOf('mySeq !== locateSeq');
    expect(firstStale).toBeGreaterThan(-1);
    expect(locateBlock.indexOf('setCurrentKey(canonical)')).toBeGreaterThan(firstStale);
    expect(locateBlock.indexOf('scrollRowIntoView(rowEl, scrollEl)')).toBeGreaterThan(lastStale);
    // 定位路径先规范化：getNode/data-key 一律用规范形（尾斜杠/双斜杠不会让定位失效）
    expect(locateBlock).toMatch(/const canonical = normalizeProjectPath\(path\)/);
    expect(locateBlock).toMatch(/getNode\(canonical\)/);
    expect(locateBlock).not.toMatch(/getNode\(path\)/);
  });

  it('locate 失败静默返回 null（不向调用方抛出，定位失败不影响浏览）', () => {
    const locateBlock = treeSrc.match(/async function locate[\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(locateBlock).toMatch(/catch\s*\{[\s\S]*?return null;\s*\}/);
    expect(locateBlock).not.toMatch(/\bthrow\b/);
  });

  /**
   * 深层文件直达的滚动时机：el-tree 把子层包在 el-collapse-transition 里（动画期间用 inline
   * max-height 撑高，.3s），动画没结束就滚，容器可滚动高度还没长出来 → scrollIntoView 被钳到 0，
   * 目标行停在容器外（fg100 的 src/router 有 648 项，稳定复现）。因此 locate 必须先等
   * 「展开动画结束 + 树层高度稳定」再滚，且等待必须有界。
   */
  it('定位等树层展开稳定后再滚动：等行渲染 + 等动画结束/高度稳定（均有界超时），滚动用 scrollTop', () => {
    // ① 等目标行 DOM 出现（有界）
    expect(treeSrc).toMatch(/const ROW_RENDER_TIMEOUT_MS = \d+/);
    expect(treeSrc).toMatch(/function waitForRowRendered\(rootEl: HTMLElement, path: string\): Promise<boolean>/);
    expect(treeSrc).toMatch(/await waitForRowRendered\(rootEl, canonical\)/);
    // ② 等树层稳定：判据 = 祖先层无进行中的展开动画 + scrollHeight 与行位置连续两次采样不变
    expect(treeSrc).toMatch(/const TREE_SETTLE_TIMEOUT_MS = \d+/);
    expect(treeSrc).toMatch(/const POLL_INTERVAL_MS = \d+/);
    expect(treeSrc).toMatch(/function waitForTreeSettled\(/);
    expect(treeSrc).toMatch(/function hasRunningExpandTransition\(rowEl: HTMLElement, rootEl: HTMLElement\): boolean/);
    expect(treeSrc).toMatch(/el-tree-node__children/);
    expect(treeSrc).toMatch(/scrollEl\.scrollHeight/);
    // 稳定判据是合取式：祖先层无进行中动画 + 高度/行位置连续两次采样不变；只留 stable>=2 即红
    const settleBody = treeSrc.match(/async function waitForTreeSettled[\s\S]*?\n\}/)?.[0] ?? '';
    expect(settleBody).toMatch(/stable >= 2 && !hasRunningExpandTransition\(rowEl, rootEl\)/);
    // ③ locate 的滚动前必须先等稳定（有界超时兜底，locate 绝不挂起）
    expect(treeSrc).toMatch(/await waitForTreeSettled\(rootEl, scrollEl, canonical\)/);
    // ④ 滚动动作：直接设容器 scrollTop（scrollIntoView 的 nearest 在高度未长出来时会被钳到 0）
    expect(treeSrc).toMatch(/scrollRowIntoView\(rowEl, scrollEl\)/);
    // ⑤ 所有新等待都有上限：不出现无界循环
    const settleBlock = treeSrc.match(/async function waitForTreeSettled[\s\S]*?\n\}/)?.[0] ?? '';
    expect(settleBlock).toMatch(/deadline = Date\.now\(\) \+ TREE_SETTLE_TIMEOUT_MS/);
    expect(settleBlock).toMatch(/while \(Date\.now\(\) < deadline\)/);
  });

  it('浏览页路由变化时调用树定位：treeRef 绑定 + locate(当前路径)', () => {
    expect(browseSrc).toMatch(/ref="treeRef"/);
    expect(browseSrc).toMatch(/treeRef\.value\?\.locate\(/);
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
    // 前端把 path 发给 api（api 端按它做子路径级拉取；整修订行已 ok 时退回过滤复用）
    expect(diffSrc).toMatch(/filePath\.value \? \{ path: filePath\.value \} : \{\}/);
    expect(diffSrc).toMatch(/from: from\.value, to: to\.value, \.\.\.params/);
    // 单文件空结果不是「区间没有差异」，是该文件没有文本差异（纯属性变更等）
    expect(diffSrc).toMatch(/纯属性变更/);
    // api 侧接线：controller 读 Query('path') 透传 service，service 在响应面按 path 过滤
    const ctrlSrc = readFileSync(join(__dirname, '..', '..', '..', 'api', 'src', 'history', 'history.controller.ts'), 'utf8');
    const svcSrc = readFileSync(join(__dirname, '..', '..', '..', 'api', 'src', 'history', 'history.service.ts'), 'utf8');
    expect(ctrlSrc).toMatch(/commits\/:rev\/diff[\s\S]*@Query\('path'\) path\?: string/);
    expect(svcSrc).toMatch(/filterByPath\(hit, sub \|\| undefined\)/);
    expect(svcSrc).toMatch(/f\.path === path/);
  });

  it('单文件模式是子路径级拉取（不是只过滤响应）：入队带 path、worker 拼 ${svnUrl}/${path} 子树 URL、落库行带 path 列', () => {
    const svcSrc = readFileSync(join(__dirname, '..', '..', '..', 'api', 'src', 'history', 'history.service.ts'), 'utf8');
    const queueSrc = readFileSync(join(__dirname, '..', '..', '..', 'api', 'src', 'queue', 'commit-diff-queue.service.ts'), 'utf8');
    const procSrc = readFileSync(join(__dirname, '..', '..', '..', 'worker', 'src', 'commitdiff', 'commit-diff.processor.ts'), 'utf8');
    const dbRoot = join(__dirname, '..', '..', '..', '..', 'packages', 'db', 'src');
    // api 读面：整修订行（path=''）与子路径行一次取回，两形态独立冷却；入队透传 path
    expect(svcSrc).toMatch(/AND path IN \('', \$5\)/);
    expect(svcSrc).toMatch(/enqueueCommitDiff\(projectId, kind, from, to, sub \|\| undefined\)/);
    // api 生产端：jobId 与载荷都带 path（大修订下单文件秒级，不再拉全量）
    expect(queueSrc).toMatch(/commitDiffJobId\(projectId, kind, fromRev, toRev, path\)/);
    expect(queueSrc).toMatch(/fromRev, toRev, path \}, \{/);
    // worker：子树 URL（svnUrl 剥尾斜杠后拼 /${sub}）+ Index 是子树锚定相对（实测），
    // joinSubPath 补回前缀；upsert 键含 path
    expect(procSrc).toMatch(/svnUrl\.replace\([^)]*\)\}\/\$\{sub\}/);
    expect(procSrc).toMatch(/joinSubPath\(sub, toProjectRelativePath/);
    expect(procSrc).toMatch(/ON CONFLICT \(project_id, kind, from_rev, to_rev, path\)/);
    // 迁移：commit_diffs 有 path 列且唯一约束扩为含 path（空串=整修订，旧行兼容）
    const migSrc = readFileSync(join(dbRoot, 'migrations', '1760000000007-CommitDiffPath.ts'), 'utf8');
    expect(migSrc).toMatch(/ADD COLUMN path VARCHAR\(512\) NOT NULL DEFAULT ''/);
    expect(migSrc).toMatch(/UNIQUE \(project_id, kind, from_rev, to_rev, path\)/);
  });
});

/**
 * 历史页「加入评审」接线：手动把整工程历史里的一个提交挂进评审任务列表（含 AI 初审）。
 * 架构：api 不直接建评审（建评审的副作用——路由指派/diff 落库/超时/AI 入队——全在
 * worker），只投 manual 批次进 commit-review 队列；worker 的 runBatch 见 manual 跳过
 * auto_review 开关闸（手动是用户明确意志），其余流程与自动评审完全同款。
 * 本组钉四件事：入口与隐藏条件、api 端点与短路、两个 module 的 DI 装配（ReviewsModule
 * 自持 HistoryService，漏列第四依赖容器启动即崩——实际事故教训）、worker 的开关闸分叉。
 */
describe('历史页「加入评审」接线', () => {
  const historySrc = readFileSync(join(__dirname, 'HistoryView.vue'), 'utf8');
  const webApiSrc = readFileSync(join(__dirname, '..', 'api.ts'), 'utf8');
  const apiRoot = join(__dirname, '..', '..', '..', 'api', 'src');
  const workerRoot = join(__dirname, '..', '..', '..', 'worker', 'src');
  const ctrlSrc = readFileSync(join(apiRoot, 'history', 'history.controller.ts'), 'utf8');
  const svcSrc = readFileSync(join(apiRoot, 'history', 'history.service.ts'), 'utf8');
  const historyModuleSrc = readFileSync(join(apiRoot, 'history', 'history.module.ts'), 'utf8');
  const reviewsModuleSrc = readFileSync(join(apiRoot, 'reviews', 'reviews.module.ts'), 'utf8');
  const processorSrc = readFileSync(join(workerRoot, 'review', 'review.processor.ts'), 'utf8');
  const reviewWorkerSrc = readFileSync(join(workerRoot, 'review', 'review-worker.service.ts'), 'utf8');

  it('整工程历史的操作列有「加入评审」，单文件模式（?path=）不显示；已加入的行变「查看评审」链接', () => {
    expect(historySrc).toMatch(/加入评审/);
    // 只对整工程历史开放（用户口径：单文件历史不管评审）
    expect(historySrc).toMatch(/<template v-if="!filePath">/);
    expect(historySrc).toMatch(/reviewingRev === row\.revision/);
    expect(historySrc).toMatch(/function joinReview/);
    // 已有评审 → 跳评审详情（不是再发一次请求）
    expect(historySrc).toMatch(/:to="`\/reviews\/\$\{row\.reviewId\}`"/);
    expect(historySrc).toMatch(/查看评审/);
  });

  it('点击走 POST 端点；202（异步创建中）提示后延迟重查列表，200（已存在）行内标记不重查', () => {
    expect(historySrc).toMatch(/requestCommitReview\(project\.value\.id, rev\)/);
    expect(historySrc).toMatch(/r\.queued/);
    // 两轮延迟刷新等 worker 建完评审（列表重查带回 reviewId）
    expect(historySrc).toMatch(/\[4_000, 12_000\]/);
    expect(historySrc).toMatch(/function markReviewed/);
    // 前端 API 面：函数存在，CommitItem 带 reviewId（行内状态源）
    expect(webApiSrc).toMatch(/export function requestCommitReview/);
    expect(webApiSrc).toMatch(/projects\/\$\{projectId\}\/commits\/\$\{rev\}\/review/);
    expect(webApiSrc).toMatch(/reviewId: number \| null/);
  });

  it('api 端点存在且幂等短路：POST /projects/:id/commits/:rev/review，已建评审直接回 id，未建入队回 202', () => {
    expect(ctrlSrc).toMatch(/@Post\(':id\/commits\/:rev\/review'\)/);
    expect(svcSrc).toMatch(/async requestReview\(/);
    // 幂等三态：已存在短路（不入队）、修订未同步 404、否则入队 + 202
    expect(svcSrc).toMatch(/existed: true/);
    expect(svcSrc).toMatch(/该修订尚未同步进知识库/);
    expect(svcSrc).toMatch(/enqueueManualReview\(projectId, rev\)/);
    expect(svcSrc).toMatch(/HttpStatus\.ACCEPTED/);
  });

  it('commits 列表带回每行的评审 id（历史页行内状态源；一次有界查询不进 kb-core）', () => {
    // review-delegation：同一查询带上可见性片段（转派评审仅参与人回 reviewId），admin 不拼片段
    expect(svcSrc).toMatch(/SELECT r\.revision, r\.id FROM reviews r\s+WHERE r\.project_id = \$1 AND r\.revision = ANY\(\$2\)/);
    expect(svcSrc).toMatch(/reviewVisibleInProjectSql\('r', '\$3'\)/);
    expect(svcSrc).toMatch(/reviewId: reviewIds\.get\(r\.revision\) \?\? null/);
  });

  it('manual 批次的队列载荷带开关闸豁免标记；worker 的 runBatch 只跳 auto_review 闸，不绕过编排', () => {
    const queueSrc = readFileSync(join(apiRoot, 'queue', 'commit-review-queue.service.ts'), 'utf8');
    // 载荷带 manual + 幂等 jobId（batchId 固定拼成 3 段冒号）
    expect(queueSrc).toMatch(/manual: true/);
    expect(queueSrc).toMatch(/manual-r\$\{revision\}/);
    expect(queueSrc).toMatch(/reviewJobId\(projectId, batchId\)/);
    // worker：开关闸分叉（唯一差异点）
    expect(processorSrc).toMatch(/!project\.auto_review && !opts\.manual/);
    expect(reviewWorkerSrc).toMatch(/\{ manual: manual === true \}/);
  });

  it('DI 装配：HistoryService 的第四依赖 CommitReviewQueueService 在两个 module 都注册（漏列容器启动即崩）', () => {
    expect(historyModuleSrc).toMatch(/CommitReviewQueueService/);
    // ReviewsModule 自持 HistoryService 实例（HistoryModule 无 exports），依赖必须同列
    expect(reviewsModuleSrc).toMatch(/providers: \[[\s\S]*CommitReviewQueueService/);
  });
});

/**
 * 项目详情页「AI 初审」设置卡的接线（admin）：项目级开关 + 默认引擎走
 * PATCH /admin/projects/:id。后端早已支持（此前只能手打 curl），这里钉两层：
 *   ① 页面真的有入口（开关/引擎下拉/保存按钮 + 轮询下只快照一次的防覆盖守卫）；
 *   ② 重跑链路的服务端三件套（controller 路由 + service 重置 SQL + 队列 3 段 jobId）。
 */
describe('项目详情页 AI 初审设置与重跑链路', () => {
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');
  const apiRoot = join(__dirname, '..', '..', '..', 'api', 'src');
  const workerRoot = join(__dirname, '..', '..', '..', 'worker', 'src');
  const ctrlSrc = readFileSync(join(apiRoot, 'reviews', 'reviews.controller.ts'), 'utf8');
  const svcSrc = readFileSync(join(apiRoot, 'reviews', 'reviews.service.ts'), 'utf8');
  const moduleSrc = readFileSync(join(apiRoot, 'reviews', 'reviews.module.ts'), 'utf8');
  const queueSrc = readFileSync(join(apiRoot, 'queue', 'ai-review-queue.service.ts'), 'utf8');
  const processorSrc = readFileSync(join(workerRoot, 'ai', 'ai-review.processor.ts'), 'utf8');

  it('设置卡真的渲染：开关 + 引擎下拉（两个引擎的选项）+ 保存，且 admin 专属', () => {
    expect(detailSrc).toMatch(/class="ai-settings"/);
    expect(detailSrc).toMatch(/v-model="aiCfg\.enabled"/);
    expect(detailSrc).toMatch(/v-model="aiCfg\.engine"/);
    expect(detailSrc).toMatch(/value="llm-rag"/);
    expect(detailSrc).toMatch(/value="claude-headless"/);
    expect(detailSrc).toMatch(/@click="saveAiCfg"/);
  });

  it('保存真的发起：updateProjectAiConfig 带本项目 id 与开关/引擎两字段', () => {
    expect(detailSrc).toMatch(/await updateProjectAiConfig\(Number\(id\),\s*\{ aiReviewEnabled: aiCfg\.value\.enabled, aiEngine: aiCfg\.value\.engine \}\)/);
  });

  it('可编辑副本只在首次拿到项目行时快照（5s 轮询不得覆盖用户编辑中途的状态）', () => {
    expect(detailSrc).toMatch(/aiCfgInit/);
    expect(detailSrc).toMatch(/if \(!v \|\| aiCfgInit\) return;/);
  });

  it('重跑端点：POST /reviews/:id/ai-review，admin 专用（403 文案）+ 引擎词表 DTO', () => {
    expect(ctrlSrc).toMatch(/@Post\(':id\/ai-review'\)/);
    expect(ctrlSrc).toMatch(/仅管理员可重新初审/);
    expect(ctrlSrc).toMatch(/RerunAiReviewDto/);
  });

  it('service 重置语义：ai_state 回 pending、清 ai_error 与 ai_batch（旧分批摘要不留）、落用户选的引擎后再入队', () => {
    expect(svcSrc).toMatch(/UPDATE reviews SET ai_state='pending', ai_error=NULL, ai_batch=NULL, ai_engine=\$2 WHERE id=\$1/);
    expect(svcSrc).toMatch(/enqueueRerun\(reviewId, engine\)/);
  });

  it('队列 jobId 是 3 段冒号（bullmq 硬约束：自定义 jobId 含冒号必须恰好 3 段）', () => {
    expect(queueSrc).toMatch(/ai-rerun:\$\{reviewId\}:go/);
    expect(queueSrc).toMatch(/force: true/);
  });

  it('worker 替换语义：force 绕过 done/partial 终态闸 + 同引擎整组 DELETE（另一引擎意见保留）', () => {
    expect(processorSrc).toMatch(/\(row\.ai_state === 'done' \|\| row\.ai_state === 'partial'\) && !opts\.force/);
    expect(processorSrc).toMatch(/DELETE FROM review_comments WHERE review_id=\$1 AND source='ai' AND engine=\$2/);
  });

  it('DI 装配：AiReviewQueueService 在 ReviewsModule 注册（漏列容器启动即崩，CommitDiff 同款教训）', () => {
    expect(moduleSrc).toMatch(/providers: \[[\s\S]*AiReviewQueueService/);
  });
});

/**
 * 目录浏览视图：/browse/:slugs/*path 既可能指向文件也可能指向目录。Task 2 的 locate
 * 返回节点（TreeNode）供分流消费；目录右侧只列一层子项且必须走 /tree（拿目录路径去
 * /file 探测只会得到 404/415 噪音）。文件与目录共用 .file-head，History 只对文件出现。
 * 本组钉分流三态、取数端点、竞态守卫（loadSeq）与树行点击契约（目录行也导航）。
 */
describe('目录浏览视图', () => {
  const browseSrc = readFileSync(join(__dirname, 'BrowseView.vue'), 'utf8');
  const treeSrc = readFileSync(join(__dirname, '..', 'components', 'ProjectFileTree.vue'), 'utf8');
  const tableSrc = readFileSync(join(__dirname, '..', 'components', 'DirectoryTable.vue'), 'utf8');

  it('页面有 none/file/dir 三态、loading 占位与目录列表状态（resetAll 清空但不递增 loadSeq）', () => {
    expect(browseSrc).toMatch(/const kind = ref<'none' \| 'file' \| 'dir'>\('none'\)/);
    expect(browseSrc).toMatch(/const loading = ref\(false\)/);
    expect(browseSrc).toMatch(/v-else-if="loading"/);
    expect(browseSrc).toMatch(/const dirEntries = ref<DirectoryEntry\[\]>\(\[\]\)/);
    expect(browseSrc).toMatch(/const dirLoading = ref\(false\)/);
    expect(browseSrc).toMatch(/const dirErr = ref\(''\)/);
    expect(browseSrc).toMatch(/let loadSeq = 0/);
    expect(browseSrc).toMatch(/function resetAll\(\): void/);
    // 递增只发生在 openFromRoute（resetAll 里递增会让同轮 loadFile/loadDir 立刻过期）
    const resetBlock = browseSrc.match(/function resetAll\(\): void \{[\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(resetBlock).not.toMatch(/loadSeq/);
    // resetAll 必须把上一路径的残留状态全部归零（任一漏清都会闪现旧内容/旧错误）
    for (const clearing of [
      "html.value = ''",
      'fileMeta.value = null',
      "fileErr.value = ''",
      'dirEntries.value = []',
      "dirErr.value = ''",
      "kind.value = 'none'",
      'dirLoading.value = false',
      'loading.value = false',
    ]) {
      expect(resetBlock).toContain(clearing);
    }
  });

  it('目录取数走 /tree 且带 params.path：目录分支不得调 /file', () => {
    expect(browseSrc).toMatch(/async function loadDir\(path: string, seq: number\): Promise<'ok' \| 'notfound' \| 'error'>/);
    const dirBlock = browseSrc.match(/async function loadDir[\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(dirBlock).toMatch(/\/tree`/);
    expect(dirBlock).toMatch(/params:\s*\{\s*path\s*\}/);
    expect(dirBlock).not.toMatch(/\/file`/);
    // 先目录后文件、文件项带 size、每项带最后提交（目录取 dirLastCommits，文件取自身 lastCommit）
    expect(dirBlock).toMatch(/\.\.\.r\.data\.dirs\.map/);
    expect(dirBlock).toMatch(/\.\.\.r\.data\.files\.map/);
    expect(dirBlock).toMatch(/size: f\.size/);
    expect(dirBlock).toMatch(/lastCommit: r\.data\.dirLastCommits\?\.\[d\] \?\? null/);
    expect(dirBlock).toMatch(/lastCommit: f\.lastCommit \?\? null/);
  });

  it('文件加载是三态返回：仅 404（missing）允许目录兜底，403/413/415/网络等不得落到目录视图', () => {
    expect(browseSrc).toMatch(/async function loadFile\(path: string\): Promise<'ok' \| 'missing' \| 'error'>/);
    const fileBlock = browseSrc.match(/async function loadFile[\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(fileBlock).toMatch(/return 'ok'/);
    expect(fileBlock).toMatch(/return 'error'/);
    // 「只有 404 才 missing」钉成块内不变式（而非某处存在字面量）：
    // 唯一一处 return 'missing' 必须落在 status === 404 的 if 块里，改条件/挪出去即红
    expect(countMatches(fileBlock, /return 'missing'/g)).toBe(1);
    const notFoundBlock = braceBlock(fileBlock, 'if (status === 404)');
    expect(notFoundBlock).toMatch(/return 'missing'/);
    expect(notFoundBlock).toMatch(/fileErr\.value/);
    // 403/413/415/网络走 error 分支：不存在「非 404 也 missing」的写法
    expect(fileBlock).not.toMatch(/status !== 404[\s\S]{0,160}return 'missing'/s);
    expect(fileBlock).not.toMatch(/status !== 403[\s\S]{0,160}return 'missing'/s);
    expect(fileBlock).toMatch(/status === 403/);
    expect(fileBlock).toMatch(/文件加载失败/);
    // 文件分支不请求 /tree（目录端点只归 loadDir）
    expect(fileBlock).not.toMatch(/\/tree`/);
    // 兜底条件：仅 missing 且未过期（过期响应的 error 不能触发目录请求）
    const openBlock = browseSrc.match(/async function openFromRoute[\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(openBlock).toMatch(/if \(r !== 'missing'\) return;/);
    expect(openBlock).toMatch(/await loadDir\(p, seq\)/);
    expect(countMatches(openBlock, /seq !== loadSeq/g)).toBeGreaterThanOrEqual(2);
    // 竞态守卫逐边界生效：loadFile 每个 await 之后（4 处）、loadDir 两个写入点（2 处）+ finally（1 处）
    expect(countMatches(fileBlock, /seq !== loadSeq/g)).toBe(4);
    const dirBlock = browseSrc.match(/async function loadDir[\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(countMatches(dirBlock, /seq !== loadSeq/g)).toBe(2);
    expect(countMatches(dirBlock, /seq === loadSeq/g)).toBe(1);
  });

  it('目录请求期间显示骨架屏，失败给「目录加载失败」，空目录给 el-empty', () => {
    // 骨架屏交给 DirectoryTable 的 loading prop（目录分支不再自绘 el-skeleton）
    expect(browseSrc).toMatch(/<DirectoryTable[\s\S]*?:loading="dirLoading"/);
    expect(tableSrc).toMatch(/v-if="loading"/);
    expect(browseSrc).toMatch(/dirErr\.value = '目录加载失败'/);
    expect(browseSrc).toMatch(/description="目录为空"/);
  });

  it('无 path 保持「左侧选择文件」空态且不发请求；有 path 未就绪时先给骨架屏', () => {
    const openBlock = browseSrc.match(/async function openFromRoute[\s\S]*?\n\}\n/)?.[0] ?? '';
    const guard = openBlock.indexOf('if (!project.value || !p)');
    expect(guard).toBeGreaterThan(-1);
    // 空 path 在任何定位/取数之前返回（不发 /tree、/file）
    expect(openBlock.indexOf('locate(')).toBeGreaterThan(guard);
    expect(openBlock.indexOf('loadFile(')).toBeGreaterThan(guard);
    expect(openBlock.indexOf('loadDir(')).toBeGreaterThan(guard);
    // 模板：loading 骨架先于空态；「左侧选择文件」只在 v-else（kind==='none' 且非 loading）出现
    expect(browseSrc).toMatch(/<el-skeleton v-else-if="loading" :rows="\d+" animated \/>/);
    expect(browseSrc).toMatch(/v-else-if="loading"[\s\S]*?v-else description="左侧选择文件"/);
    expect(browseSrc).toMatch(/<el-empty v-else description="左侧选择文件" \/>/);
  });

  it('目录分支改用 DirectoryTable：三个 emit 接线，条目名称点击走 openEntry', () => {
    expect(browseSrc).toMatch(/<DirectoryTable/);
    expect(browseSrc).toMatch(/@open-dir="openDir"/);
    expect(browseSrc).toMatch(/@open-file="openFile"/);
    expect(browseSrc).toMatch(/@open-commit="openCommit"/);
    expect(browseSrc).toMatch(/function openEntry\(name: string\): void/);
    expect(browseSrc).toMatch(/function openDir\(name: string\): void/);
    expect(browseSrc).toMatch(/function openFile\(name: string\): void/);
    // 跳转口径：/browse/<product>/<project>/<name 规范化后的完整路径>
    const openEntryBlock = browseSrc.match(/function openEntry[\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(openEntryBlock).toMatch(/router\.push/);
    expect(openEntryBlock).toMatch(/\/browse\//);
    expect(openEntryBlock).toMatch(/\$\{productSlug\(\)\}/);
    expect(openEntryBlock).toMatch(/\$\{projectSlug\(\)\}/);
    expect(openEntryBlock).toMatch(/normalizeProjectPath/);
  });

  it('点击提交信息跳整修订 diff，不附加 path', () => {
    const block = browseSrc.match(/function openCommit\(revision: number\): void \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(block).toMatch(/\/diff\/\$\{productSlug\(\)\}\/\$\{projectSlug\(\)\}/);
    expect(block).toMatch(/query: \{ rev: revision \}/);
    expect(block).not.toMatch(/query:\s*\{[^}]*path/);
  });

  it('History 按钮只在文件形态出现（目录没有提交历史入口）', () => {
    expect(browseSrc).toMatch(/<el-button v-if="kind === 'file'" size="small" @click="goHistory">History<\/el-button>/);
  });

  it('树行点击契约：行点击不再触发展开，目录行与文件行同样导航到 /browse', () => {
    expect(treeSrc).toMatch(/:expand-on-click-node="false"/);
    const clickBlock = treeSrc.match(/function onNodeClick\([\s\S]*?\n\}\n/)?.[0] ?? '';
    expect(clickBlock).not.toMatch(/data\.leaf/);
    expect(clickBlock).toMatch(/router\.push/);
    expect(clickBlock).toMatch(/\/browse\/\$\{props\.productSlug\}\/\$\{props\.projectSlug\}\/\$\{data\.path\}/);
    // 浏览页自身仍不重复实现树加载/点击（树逻辑只在组件里）
    expect(browseSrc).not.toMatch(/function loadNode/);
    expect(browseSrc).not.toMatch(/function onNodeClick/);
  });
});

/**
 * 项目详情页平铺目录（GitHub 仓库首页同款）：主区显示**当前目录**的条目列表，当前目录由
 * `?path=` 查询参数维护（与浏览页的路由路径参数是两套语义，但共用同一「项目相对路径」
 * 坐标系 normalizeProjectPath）；原文件树移入右栏可折叠导航卡（默认收起、展开才挂载）。
 * 本组把「主列接线 / 面包屑 / 目录与文件分流 / 重拉守卫 / 折叠卡」五件事钉成断言。
 */
describe('项目详情页平铺目录与文件树导航', () => {
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');

  it('主列接入 DirectoryTable，当前目录由 ?path= 维护', () => {
    expect(detailSrc).toMatch(/<DirectoryTable/);
    expect(detailSrc).toMatch(/:entries="dirEntries"/);
    expect(detailSrc).toMatch(/:loading="dirLoading"/);
    expect(detailSrc).toMatch(/const currentPath = computed\(\(\) => normalizeProjectPath\(String\(route\.query\.path \?\? ''\)\)\)/);
  });

  it('目录列表限高 80vh 并在框内滚动（条目多时不把整页撑出屏幕）', () => {
    const dirBox = detailSrc.match(/\.dir-box \{[^}]*\}/)?.[0] ?? '';
    expect(dirBox).toMatch(/max-height:\s*80vh/);
    expect(dirBox).toMatch(/overflow-y:\s*auto/);
    // 顶部不留内边距：否则吸顶表头上方会露出滚过去的行（crumbs 与表头之间「缝隙透行」）
    expect(dirBox).toMatch(/padding:\s*0\s+8px\s+8px/);
  });

  it('面包屑首段项目名回根目录，后续段逐级可点', () => {
    expect(detailSrc).toMatch(/class="crumbs"/);
    expect(detailSrc).toMatch(/gotoCrumb\(''\)/);
    expect(detailSrc).toMatch(/v-for="c in crumbs"/);
    expect(detailSrc).toMatch(/@click="gotoCrumb\(c\.path\)"/);
  });

  it('目录行只改 ?path= 留在详情页；文件行跳 /browse', () => {
    const dirBlock = detailSrc.match(/function openDir[\s\S]*?\n\}/)?.[0] ?? '';
    // 语义断言（不是拼写断言）：query 对象里必须带 path: next
    expect(dirBlock).toMatch(/query:\s*\{[^}]*path:\s*next[^}]*\}/);
    // 展开而非覆盖：其它 query 参数（如未来的 ?tab=review）不能被冲掉
    expect(dirBlock).toMatch(/\.\.\.route\.query/);
    expect(dirBlock).not.toMatch(/\/browse\//);
    const fileBlock = detailSrc.match(/function openFile[\s\S]*?\n\}/)?.[0] ?? '';
    expect(fileBlock).toMatch(/\/browse\/\$\{p\.value!\.productSlug\}\/\$\{p\.value!\.slug\}\/\$\{full\}/);
  });

  it('面包屑回根目录只清 path，不清空其它 query 参数（展开而非覆盖）', () => {
    const crumbBlock = detailSrc.match(/function gotoCrumb[\s\S]*?\n\}/)?.[0] ?? '';
    expect(crumbBlock).toMatch(/\.\.\.route\.query/);
    // path 为空时写 undefined（vue-router stringifyQuery 剔除 undefined），而不是把 query 整个换掉
    expect(crumbBlock).toMatch(/path:\s*path\s*\|\|\s*undefined/);
  });

  it('首次加载未完成时不闪「目录为空」：空态要求已加载过', () => {
    expect(detailSrc).toMatch(/dirLoaded/);
    expect(detailSrc).toMatch(/v-else-if="dirLoaded && !dirLoading && dirEntries\.length === 0"/);
  });

  it('path 或 lastSyncedRev 变化才重拉当前目录', () => {
    expect(detailSrc).toMatch(/watch\(\(\) => route\.query\.path, \(\) => void loadDir\(\)\)/);
    expect(detailSrc).toMatch(/watch\(\(\) => p\.value\?\.lastSyncedRev, \(\) => void loadDir\(\)\)/);
    expect(detailSrc).toMatch(/if \(path === loadedPath && rev === loadedRev\) return;/);
    expect(detailSrc).toMatch(/seq !== dirSeq/);
  });

  it('文件树导航在右栏折叠卡，默认收起、展开才挂载', () => {
    expect(detailSrc).toMatch(/<div class="kb-card tree-nav">/);
    expect(detailSrc).toMatch(/文件树导航/);
    expect(detailSrc).toMatch(/v-model="treeNavActive"/);
    expect(detailSrc).toMatch(/v-if="treeNavOpen"/);
    expect(detailSrc).toMatch(/<ProjectFileTree\b[^>]*:project-id="p\.id"/s);
  });
});

/**
 * 最后提交跳转口径统一：目录列表里的版本号/日志/时间三处都跳「整修订 diff」，
 * 与历史页 HistoryView.goDiff 同口径——diffQuery 只在用户正看着某个文件时才附加
 * path 过滤，否则退化为纯 { rev }。本组把两页 openCommit 与历史页 goDiff 的
 * 口径钉成断言，防止哪天有人顺手加了 path 过滤导致跳到单文件 diff。
 */
describe('最后提交跳转口径统一', () => {
  const browseSrc = readFileSync(join(__dirname, 'BrowseView.vue'), 'utf8');
  const detailSrc = readFileSync(join(__dirname, 'ProjectDetailView.vue'), 'utf8');
  const historySrc = readFileSync(join(__dirname, 'HistoryView.vue'), 'utf8');

  it('两页 openCommit 都只带 rev，不带 path 过滤', () => {
    for (const src of [browseSrc, detailSrc]) {
      const block = src.match(/function openCommit\(revision: number\): void \{[\s\S]*?\n\}/)?.[0] ?? '';
      expect(block).toMatch(/\/diff\//);
      expect(block).toMatch(/query: \{ rev: revision \}/);
      expect(block).not.toMatch(/query:\s*\{[^}]*path/);
    }
  });

  it('与历史页 goDiff 同口径：整修订 diff（无文件过滤时 query 仅 rev）', () => {
    const goDiff = historySrc.match(/function goDiff[\s\S]*?\n\}/)?.[0] ?? '';
    expect(goDiff).toMatch(/path: `\/diff\/\$\{productSlug\.value\}\/\$\{projectSlug\.value\}`/);
    expect(goDiff).toMatch(/query: diffQuery\(\{ rev \}\)/);
  });
});
